#!/bin/bash
# A stand-in for ssh: it records its argv beside itself. A master writes its pid to the control path and lives until it is
# killed or told to exit; a command "on the host" runs here. A file "fail" beside it refuses every connect.
here=$(dirname "$0")
printf '%s\n' "$*" >>"$here/argv.log"

mode=run
socket=''
op=''
command=''
while [ $# -gt 0 ]; do
  case $1 in
    -M) mode=master ;;
    -S) socket=$2 && shift ;;
    -O) mode=control && op=$2 && shift ;;
    -o | -R) shift ;;
    --) command=$2 && break ;;
  esac
  shift
done

case $mode in
  master)
    [ -e "$here/fail" ] && exit 255
    echo $$ >"$socket"
    exec sleep 600
    ;;
  control)
    pid=$(cat "$socket" 2>/dev/null) && kill -0 "$pid" 2>/dev/null || exit 255
    [ "$op" = exit ] && kill "$pid"
    exit 0
    ;;
  run) exec bash -c "$command" ;;
esac
