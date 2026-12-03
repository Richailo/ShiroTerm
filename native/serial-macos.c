#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <stdio.h>
#include <string.h>

static void string_property(io_service_t service, CFStringRef name, char *out, size_t size)
{
    CFTypeRef value = IORegistryEntrySearchCFProperty(service, kIOServicePlane, name,
        kCFAllocatorDefault, kIORegistryIterateRecursively | kIORegistryIterateParents);
    if (value) {
        if (CFGetTypeID(value) == CFStringGetTypeID())
            CFStringGetCString((CFStringRef)value, out, (CFIndex)size, kCFStringEncodingUTF8);
        CFRelease(value);
    }
}

static void usb_id(io_service_t service, CFStringRef name, char out[5])
{
    CFTypeRef value = IORegistryEntrySearchCFProperty(service, kIOServicePlane, name,
        kCFAllocatorDefault, kIORegistryIterateRecursively | kIORegistryIterateParents);
    if (value) {
        int id = 0;
        if (CFGetTypeID(value) == CFNumberGetTypeID() &&
            CFNumberGetValue((CFNumberRef)value, kCFNumberIntType, &id) && id > 0 && id <= 0xffff)
            snprintf(out, 5, "%04x", (unsigned)id);
        CFRelease(value);
    }
}

static void print_field(const char *text, char separator)
{
    for (const unsigned char *p = (const unsigned char *)text; *p; ++p) printf("%02x", (unsigned)*p);
    putchar(separator);
}

int list_macos(void)
{
    io_iterator_t iterator;
    if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOSerialBSDClient"), &iterator) != KERN_SUCCESS)
        return 2;
    io_service_t service;
    while ((service = IOIteratorNext(iterator))) {
        char port[1024] = "", label[256] = "", vendor[256] = "";
        char serial[256] = "", identity[280] = "", vid[5] = "", pid[5] = "";
        string_property(service, CFSTR("IOCalloutDevice"), port, sizeof(port));
        if (!strncmp(port, "/dev/cu.", 8)) {
            string_property(service, CFSTR("USB Product Name"), label, sizeof(label));
            string_property(service, CFSTR("USB Vendor Name"), vendor, sizeof(vendor));
            string_property(service, CFSTR("USB Serial Number"), serial, sizeof(serial));
            usb_id(service, CFSTR("idVendor"), vid);
            usb_id(service, CFSTR("idProduct"), pid);
            if (vid[0] && pid[0] && serial[0])
                snprintf(identity, sizeof(identity), "%s:%s:%s", vid, pid, serial);
            print_field(port, '\t');
            print_field(label[0] ? label : port + 5, '\t');
            print_field(vendor, '\t');
            print_field(vid, '\t');
            print_field(pid, '\t');
            print_field(identity, '\n');
        }
        IOObjectRelease(service);
    }
    IOObjectRelease(iterator);
    return 0;
}
