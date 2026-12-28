#!/bin/bash
# Public traversal check for unsigned GitHub Mac builds. The private identity
# patterns stay on the signing machine. A read error must also fail the build.
#
# Search raw chunks with index. A match can span two reads, so carry the last probe-length minus one bytes forward.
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
    close($file) or $bad = 1;
  }
  exit($bad ? 2 : $hit ? 0 : 1);
' -- "$@" || status=$?
[[ $status == 1 ]]
