#!/bin/sh
set -eu
install=$SHIRO_UPDATE_INSTALL
incoming=$SHIRO_UPDATE_INCOMING
previous=$SHIRO_UPDATE_PREVIOUS
program=$SHIRO_UPDATE_EXE
nonce=$SHIRO_UPDATE_NONCE
state=$SHIRO_UPDATE_STATE
profile=$SHIRO_UPDATE_PROFILE
backup=$state/$nonce.profile-backup
old_pid=$SHIRO_UPDATE_PID
original_moved=0
replacement_moved=0
replacement_pid=''
launch_app() {
    if [ "${SHIROTERM_TEST_USER_DATA:-}" = "$profile" ]; then
        set -- "$@" --shiro-smoke
    fi
    exec "$install/$program" "$@"
}
rollback() {
    if [ -n "$replacement_pid" ]; then
        kill "$replacement_pid" 2>/dev/null || true
        wait "$replacement_pid" 2>/dev/null || true
    fi
    if [ "$replacement_moved" = 1 ]; then mv -- "$install" "$incoming" || return; fi
    if [ "$original_moved" = 1 ]; then mv -- "$previous" "$install" || return; fi
    if [ "$replacement_moved" = 1 ]; then cp -pR "$backup/." "$profile" || return; fi
    printf '%s' rolled-back >"$state/$nonce.result"
    if [ "$original_moved" = 1 ]; then
        launch_app </dev/null >/dev/null 2>&1 &
    fi
}
trap rollback EXIT
count=0
while kill -0 "$old_pid" 2>/dev/null; do
    [ "$count" -lt 60 ] || exit 1
    count=$((count+1))
    sleep 1
done
umask 077
mkdir -- "$backup"
for file in "$profile"/profiles-* "$profile"/secrets-* "$profile"/known-hosts-* \
    "$profile"/server-* "$profile"/sync-baseline-* "$profile/Local Storage" \
    "$profile/Preferences" "$profile/Secure Preferences" "$profile"/connection-settings.json*; do
    if [ -e "$file" ]; then cp -pR "$file" "$backup"; fi
done
mv -- "$install" "$previous"
original_moved=1
mv -- "$incoming" "$install"
replacement_moved=1
cd "$install"
launch_app --shiro-update-health "$nonce" </dev/null >/dev/null 2>&1 &
replacement_pid=$!
count=0
while kill -0 "$replacement_pid" 2>/dev/null; do
    if [ -f "$state/$nonce.ready" ] && [ "$(cat "$state/$nonce.ready")" = "$nonce" ]; then
        printf '%s' installed >"$state/$nonce.result"
        trap - EXIT
        exit 0
    fi
    [ "$count" -lt 75 ] || exit 1
    count=$((count+1))
    sleep 1
done
exit 1
