#!/bin/bash
# Public traversal check for unsigned GitHub Mac builds. The private identity
# patterns stay on the signing machine. A read error must also fail the build.
#
# Every byte of every file is searched for the probe, by perl and not by the Mac's own grep: that one reads about 170 MB a
# second for a fixed string and perl's `index` some 4 GB, and a build hands this some 20 GB (both apps, their dmg and their
# zip, each whole and opened), which took nine minutes of the installers job. A match may lie across two reads: the end of
# each is kept for the next.
set -eu
[[ "$1" == artifacts && $# -gt 1 ]] || exit 2
shift
status=0
/usr/bin/perl -e '
  use strict; use warnings;
  my $probe = "PLANTED-IDENTITY-PROBE"; my ($hit, $bad) = (0, 0);
  for my $path (@ARGV) {
    my $file;
    unless (open($file, "<:raw", $path)) { print STDERR "$path: $!\n"; $bad = 1; next }
    my $seen = "";
    while (1) {
      my $n = sysread($file, my $more, 8 << 20);
      unless (defined $n) { print STDERR "$path: $!\n"; $bad = 1; last }
      last if $n == 0;
      $seen .= $more;
      if (index($seen, $probe) >= 0) { print "$path\n"; $hit = 1; last }
      $seen = substr($seen, -(length($probe) - 1)) if length($seen) >= length($probe);
    }
    close($file);
  }
  exit($bad ? 2 : $hit ? 0 : 1);
' -- "$@" || status=$?
[[ $status == 1 ]]
