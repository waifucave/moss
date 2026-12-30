"""release.sh asks a person before it sends. It runs here as a copy in a folder of its own, where Xcode, Rust and the project's scripts are stand-ins that only
write down what they were asked: nothing is built, signed or sent."""
import os, pathlib, pty, shutil, subprocess, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
XCODE = """#!/bin/bash
echo "$*" >> "$ASKED"
case "$1" in
  -version)
    echo "${FIRST_LINE:-Xcode 27.1}"
    echo "Build version 18A1"
    ;;
  -exportArchive) while [ $# -gt 0 ]; do [ "$1" = -exportPath ] && { mkdir -p "$2"; touch "$2/app.ipa"; }; [ "$1" = -exportOptionsPlist ] && grep -o '<string>upload</string>' "$2" >> "$ASKED"; shift; done; true ;;
esac
"""
CARGO = """#!/bin/bash
[ "$1" = build ] || exit 0
to=target/release; for a in "$@"; do case "$a" in aarch64-*) to="target/$a/release" ;; esac; done
mkdir -p "$to"; touch "$to/libmoss_phone_core.a" "$to/libmoss_phone_core.dylib"
"""


class Release(unittest.TestCase):
    def setUp(self):
        self.top = pathlib.Path(tempfile.mkdtemp(prefix="moss-release-row-")).resolve()
        self.addCleanup(shutil.rmtree, self.top)
        self.root, self.tools, self.asked = self.top / "repo", self.top / "tools", self.top / "asked.txt"
        self.asked.touch()
        scripts = self.root / "apps/ios/Scripts"
        for d in (scripts, self.root / "native/phone-core", self.root / "services/site", self.tools):
            d.mkdir(parents=True)
        shutil.copy(HERE / "release.sh", scripts / "release.sh")
        (scripts / "check_archive.py").write_text("")
        (self.root / "VERSION").write_text("1.2.3\n")
        (self.root / "services/site/site.json").write_text('{"phones": {"appleTeamId": "ABCDE12345"}}')
        (self.root / ".gitignore").write_text("dist/\ntarget/\n")
        for at, body in ((self.tools / "xcodebuild", XCODE), (self.tools / "cargo", CARGO), (self.tools / "rustup", "#!/bin/bash\n"),
                         (scripts / "core-xcframework.sh", "#!/bin/bash\n"), (scripts / "real-project.sh", "#!/bin/bash\n")):
            at.write_text(body)
            at.chmod(0o755)
        git = ["git", "-C", str(self.root), "-c", "user.name=Row", "-c", "user.email=row@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
        for a in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "row"]):
            subprocess.run(git + a, check=True)

    def run_it(self, *args, answer=None, **more):
        """answer: what a person types at the terminal; None: there is no terminal."""
        env = {"PATH": f"{self.tools}:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(self.top), "ASKED": str(self.asked), **more}
        ours, theirs = pty.openpty() if answer is not None else (None, subprocess.DEVNULL)
        try:
            if ours is not None:
                os.write(ours, (answer + "\n").encode())
            done = subprocess.run([str(self.root / "apps/ios/Scripts/release.sh"), *args], stdin=theirs, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env, timeout=60)
        finally:
            if ours is not None:
                os.close(ours)
                os.close(theirs)
        return done.returncode, done.stdout, self.asked.read_text()

    def test_without_the_typed_yes_nothing_is_sent(self):
        for answer in ("", "no", "y", "YES", "yes please"):
            with self.subTest(answer=answer):
                code, said, asked = self.run_it(answer=answer, MOSS_IOS_WORK=str(self.top / f"work-{len(answer)}"))
                self.assertEqual(code, 1, said)
                self.assertIn("Nothing was sent. You didn't say yes.", said)
                self.assertIn("-exportArchive", asked, "it came as far as the question")
                self.assertNotIn("<string>upload</string>", asked)

    def test_a_typed_yes_sends_both(self):
        code, said, asked = self.run_it(answer="yes")
        self.assertEqual(code, 0, said)
        self.assertEqual(asked.count("<string>upload</string>"), 2)

    def test_without_a_terminal_it_doesnt_even_begin(self):
        code, said, asked = self.run_it()
        self.assertEqual(code, 1)
        self.assertIn("The last step asks for a yes", said)
        self.assertEqual(asked, "")

    def test_a_check_sends_nothing_and_says_that_xcode_signs_in(self):
        code, said, asked = self.run_it("--check")
        self.assertEqual(code, 0, said)
        self.assertIn("Xcode signs in to Apple", said)
        self.assertNotIn("<string>upload</string>", asked)

    def test_xcode_version_is_read_once_in_full(self):
        tool = self.tools / "xcodebuild"
        tool.write_text(XCODE.replace('echo "Build version 18A1"', 'sleep 0.1; echo "Build version 18A1" || exit 1'))
        code, said, asked = self.run_it("--unsigned")
        self.assertEqual(code, 0, said)
        self.assertEqual(asked.splitlines().count("-version"), 1)

    def test_an_older_or_unknown_xcode_stops_before_archiving(self):
        for first in ("Xcode 26.4", "unknown"):
            code, said, asked = self.run_it("--unsigned", FIRST_LINE=first)
            self.assertEqual(code, 1)
            self.assertIn(first, said)
            self.assertNotIn("archive", asked)

    def test_unsigned_asks_apple_nothing(self):
        code, said, asked = self.run_it("--unsigned")
        self.assertEqual(code, 0, said)
        self.assertNotIn("-allowProvisioningUpdates", asked)
        self.assertNotIn("-exportArchive", asked)

    def test_a_folder_that_is_there_is_refused_and_left_as_it_was(self):
        mine = self.top / "mine"
        mine.mkdir()
        (mine / "letter.txt").write_text("keep")
        code, said, _ = self.run_it("--unsigned", MOSS_IOS_WORK=str(mine))
        self.assertEqual(code, 1)
        self.assertIn("is already there", said)
        self.assertEqual([p.name for p in mine.iterdir()], ["letter.txt"])


if __name__ == "__main__":
    unittest.main()
