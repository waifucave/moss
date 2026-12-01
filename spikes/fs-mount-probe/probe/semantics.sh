#!/bin/bash
# What a bot's commands need from a mount (spikes/fs-mount-probe, fact 4), run inside the mount.
#   semantics.sh <mount dir> <backing dir: the far disk, for checking what landed there>
# Prints one "[sem] name=value" line per fact. Never fails as a whole: each step says what it got.
M="$1"; B="$2"
say() { printf '[sem] %s=%s\n' "$1" "$2"; }
try() { local name="$1"; shift; local out; out=$("$@" 2>&1); local rc=$?; say "$name" "rc=$rc $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-160)"; return $rc; }
cd "$M" || { say cd "failed"; exit 0; }
mkdir -p sem && cd sem || exit 0

try write          sh -c 'printf hello > a.txt && cat a.txt'
try append         sh -c 'printf " world" >> a.txt && cat a.txt'
try truncate       sh -c 'python3 -c "import os;os.truncate(\"a.txt\",5)" && cat a.txt && wc -c < a.txt'
try create_excl    sh -c 'set -o noclobber; printf x > excl.txt && printf y > excl.txt'
try rename         sh -c 'mv a.txt b.txt && ls'
try rename_over    sh -c 'printf new > c.txt && mv c.txt b.txt && cat b.txt'
try mkdir          sh -c 'mkdir -p d1/d2/d3 && ls -d d1/d2/d3'
try rmdir_nonempty sh -c 'touch d1/f && rmdir d1'
try delete         sh -c 'rm -r d1 excl.txt && ls'
try spaces_unicode sh -c 'printf u > "a file é 日本.txt" && ls && ls "$0" | grep -c "日本"' "$B/sem"
try stat_size_mode sh -c 'printf 12345 > s.txt && chmod 640 s.txt && touch -t 202001020304 s.txt && (stat -c "%s %a %y" s.txt 2>/dev/null || stat -f "%z %Lp %Sm" s.txt)'
try stat_on_far    sh -c '(stat -c "%s %a" "$0" 2>/dev/null || stat -f "%z %Lp" "$0")' "$B/sem/s.txt"
# A 300 KB binary, through and back.
head -c 307200 /dev/urandom > /tmp/fsprobe-bin.$$ 2>/dev/null
try binary_300k    sh -c 'cp "$0" bin.dat && cmp "$0" bin.dat && cmp "$0" "$1" && echo same' /tmp/fsprobe-bin.$$ "$B/sem/bin.dat"
rm -f /tmp/fsprobe-bin.$$
# exec bit and running a program from the mount.
printf '#!/bin/sh\necho ran\n' > run.sh
try chmod_x        sh -c 'chmod +x run.sh && ls -l run.sh | cut -c1-10'
try exec_script    ./run.sh
try exec_via_sh    sh run.sh
cp /bin/echo ./echo-copy 2>/dev/null
try exec_binary    ./echo-copy binary-ran
# Links.
try symlink_make   sh -c 'ln -s /etc/hosts lnk-out && ln -s b.txt lnk-in && readlink lnk-out lnk-in'
try symlink_on_far sh -c 'readlink "$0"/lnk-out "$0"/lnk-in' "$B/sem"
try symlink_follow sh -c 'head -c 40 lnk-out | tr -d "\n"; echo " <- the CLIENT followed it to its own /etc/hosts"'
try hardlink       sh -c 'ln b.txt hard.txt && ls -li b.txt hard.txt'
# Locks, sqlite, git, mmap.
try lock_fcntl     python3 -c 'import fcntl;f=open("lk","w");fcntl.lockf(f,fcntl.LOCK_EX|fcntl.LOCK_NB);print("locked")'
try lock_flock     python3 -c 'import fcntl;f=open("lk2","w");fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);print("flocked")'
try sqlite         sh -c 'command -v sqlite3 >/dev/null || { echo no-sqlite3; exit 0; }; sqlite3 t.db "create table t(x); insert into t values(1),(2); select count(*) from t;"'
try sqlite_py      python3 -c 'import sqlite3;c=sqlite3.connect("p.db");c.execute("create table t(x)");c.execute("insert into t values(1)");c.commit();print(c.execute("select count(*) from t").fetchone()[0])'
try git            sh -c 'git init -q repo && cd repo && git config user.email p@e && git config user.name p && echo x > f && git add f && git commit -qm one && git status --porcelain && git log --oneline | wc -l'
try mmap_rw        python3 -c 'import mmap,os;open("m.bin","wb").write(b"\0"*8192);f=open("m.bin","r+b");m=mmap.mmap(f.fileno(),0);m[0:5]=b"mmapd";m.flush();m.close();f.close();print(open("m.bin","rb").read(5))'
try mmap_on_far    sh -c 'head -c 5 "$0"; echo' "$B/sem/m.bin"
try fsync          python3 -c 'import os;f=os.open("fs.txt",os.O_WRONLY|os.O_CREAT);os.write(f,b"x");os.fsync(f);os.close(f);print("ok")'
try xattr          sh -c 'command -v xattr >/dev/null && xattr -w user.k v b.txt && xattr -l b.txt || setfattr -n user.k -v v b.txt'
try far_listing    sh -c 'ls -A "$0" | tr "\n" " "' "$B/sem"
cd "$M"; rm -rf sem 2>/dev/null
exit 0
