#define _DEFAULT_SOURCE
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __linux__
#include <asm/termbits.h>
#else
#include <termios.h>
#include <IOKit/serial/ioss.h>
#endif

#define TRANSFER_LIMIT 16384

static int report(const char *error)
{
    printf("E %s\n", error);
    return 2;
}

static int configure(int fd, char **args)
{
    unsigned long baud = strtoul(args[3], NULL, 10);
    unsigned long width = strtoul(args[4], NULL, 10);
    const unsigned bits[] = {CS5, CS6, CS7, CS8};
    if (baud == 0 || baud > 4000000 || width < 5 || width > 8 ||
        (strcmp(args[5], "1") && strcmp(args[5], "2"))) {
        errno = EINVAL;
        return -1;
    }
#ifdef __linux__
    struct termios2 state;
    if (ioctl(fd, TCGETS2, &state) < 0) return -1;
#else
    struct termios state;
    if (tcgetattr(fd, &state) < 0) return -1;
#endif
    state.c_iflag = 0;
    state.c_oflag = 0;
    state.c_lflag = 0;
    state.c_cflag = CLOCAL | CREAD | bits[width - 5];
    if (!strcmp(args[5], "2")) state.c_cflag |= CSTOPB;
    if (!strcmp(args[6], "odd")) state.c_cflag |= PARENB | PARODD;
    else if (!strcmp(args[6], "even")) state.c_cflag |= PARENB;
    else if (strcmp(args[6], "none")) { errno = EINVAL; return -1; }
    if (!strcmp(args[7], "hardware")) state.c_cflag |= CRTSCTS;
    else if (!strcmp(args[7], "software")) {
        state.c_iflag |= IXON | IXOFF;
        state.c_cc[VSTART] = 17;
        state.c_cc[VSTOP] = 19;
    }
    state.c_cc[VMIN] = 1;
    state.c_cc[VTIME] = 0;
#ifdef __linux__
    state.c_cflag |= BOTHER;
    state.c_ispeed = (speed_t) baud;
    state.c_ospeed = (speed_t) baud;
    if (ioctl(fd, TCSETS2, &state) < 0) return -1;
#else
    speed_t speed = (speed_t) baud;
    if (cfsetspeed(&state, speed) < 0 || tcsetattr(fd, TCSANOW, &state) < 0) {
        if (cfsetspeed(&state, B9600) < 0 || tcsetattr(fd, TCSANOW, &state) < 0) return -1;
        if (ioctl(fd, IOSSIOSPEED, &speed) < 0) return -1;
    }
#endif
    int up = 0, down = 0;
    if (!strcmp(args[8], "on")) up |= TIOCM_DTR; else down |= TIOCM_DTR;
    if (strcmp(args[7], "hardware")) {
        if (!strcmp(args[9], "on")) up |= TIOCM_RTS; else down |= TIOCM_RTS;
    }
    if (down && ioctl(fd, TIOCMBIC, &down) < 0 && errno != ENOTTY) return -1;
    if (up && ioctl(fd, TIOCMBIS, &up) < 0) return -1;
    return 0;
}

static int nibble(char value)
{
    if (value >= '0' && value <= '9') return value - '0';
    if (value >= 'a' && value <= 'f') return value - 'a' + 10;
    return -1;
}

static int send_data(int fd, const char *input)
{
    unsigned char bytes[TRANSFER_LIMIT];
    size_t length = strcspn(input, "\n");
    if (length % 2 || length / 2 > sizeof(bytes)) { errno = EINVAL; return -1; }
    for (size_t i = 0; i < length / 2; ++i) {
        int hi = nibble(input[2 * i]), lo = nibble(input[2 * i + 1]);
        if (hi < 0 || lo < 0) { errno = EINVAL; return -1; }
        bytes[i] = (unsigned char)((hi << 4) | lo);
    }
    size_t sent = 0;
    while (sent < length / 2) {
        struct pollfd ready = {fd, POLLOUT, 0};
        int result = poll(&ready, 1, 4000);
        if (result == 0) { errno = ETIMEDOUT; return -1; }
        if (result < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (!(ready.revents & POLLOUT)) { errno = EIO; return -1; }
        ssize_t count = write(fd, bytes + sent, length / 2 - sent);
        if (count < 0) {
            if (errno == EINTR || errno == EAGAIN) continue;
            return -1;
        }
        sent += (size_t)count;
    }
    return 0;
}

static int transfer(int fd)
{
    char input[TRANSFER_LIMIT * 2 + 3];
    unsigned char data[4096];
    static const char digits[] = "0123456789abcdef";
    char output[sizeof(data) * 2 + 2];
    output[0] = 'D';
    struct pollfd pollers[] = {{STDIN_FILENO, POLLIN, 0}, {fd, POLLIN, 0}};
    puts("R");
    while (1) {
        if (poll(pollers, 2, -1) < 0) {
            if (errno == EINTR) continue;
            return report("device");
        }
        if (pollers[1].revents & POLLIN) {
            ssize_t count = read(fd, data, sizeof(data));
            if (count == 0 || (count < 0 && errno != EINTR && errno != EAGAIN))
                return report("disconnected");
            if (count > 0) {
                for (ssize_t i = 0; i < count; ++i) {
                    output[2 * i + 1] = digits[data[i] >> 4];
                    output[2 * i + 2] = digits[data[i] & 15];
                }
                output[2 * count + 1] = 0;
                puts(output);
            }
        }
        if (pollers[1].revents & (POLLERR | POLLHUP | POLLNVAL)) return report("disconnected");
        if (pollers[0].revents & POLLIN) {
            if (!fgets(input, sizeof(input), stdin) || !strcmp(input, "Q\n")) return 0;
            int result;
            if (!strcmp(input, "B\n")) {
#ifdef __linux__
                result = ioctl(fd, TCSBRK, 0);
#else
                result = tcsendbreak(fd, 0);
#endif
            } else if (input[0] == 'W' && strchr(input, '\n')) {
                result = send_data(fd, input + 1);
            } else return 64;
            if (result < 0) return report(errno == ETIMEDOUT ? "timeout" : "device");
            puts("A");
        } else if (pollers[0].revents & (POLLERR | POLLHUP | POLLNVAL)) return 0;
    }
}

#ifdef __APPLE__
int list_macos(void);
#endif

int main(int argc, char **argv)
{
    setvbuf(stdout, NULL, _IOLBF, 0);
    setvbuf(stdin, NULL, _IONBF, 0);
#ifdef __APPLE__
    if (argc == 2 && !strcmp(argv[1], "list")) return list_macos();
#endif
    if (argc != 10 || strcmp(argv[1], "open") || strncmp(argv[2], "/dev/", 5)) return 64;
    int fd = open(argv[2], O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return report(errno == EACCES || errno == EPERM || errno == EBUSY ? "denied" : "missing");
    struct stat status;
    int result;
    if (fstat(fd, &status) < 0 || !S_ISCHR(status.st_mode)) result = report("device");
    else if (ioctl(fd, TIOCEXCL) < 0) result = report("denied");
    else {
        result = configure(fd, argv) < 0 ? report("settings") : transfer(fd);
        ioctl(fd, TIOCNXCL);
    }
    close(fd);
    return result;
}
