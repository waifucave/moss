"""Every menu of the two iPhone apps is either opened on the smallest iPhone by a row of SmallestPhoneUITests, or says here why it needs none.

A menu that goes on past the screen looks whole to whoever wrote it on a larger phone, and its last entries are lost: it happened twice. So a new menu fails
here until it has a row there (`opens`), or its reason (`short`: the system's own menu with a fixed handful of entries; `list`: the system's own menu over
the person's own things, which scrolls and has no last entry to lose).
"""
import pathlib
import re
import unittest

IOS = pathlib.Path(__file__).resolve().parents[1]
VIEWS = IOS / "Packages/MossPhoneKit/Sources"
ROWS = IOS / "UITests/Shared/SmallestPhoneUITests.swift"
MENU = re.compile(r"\bMenu(?: \{|\()|\.contextMenu(?: \{|\()|UIMenu\(|\bSessionMenu\(|\bCodeAttachmentCard\(|\bHeldMessage\(|\.popover\(")

# A file's menus in their order: the row that opens it, or why it has none.
MENUS = {
    "BotPlaces.swift": ["opens testAHeldPlace"],
    "BotRoutines.swift": ["short"],
    "BotTop.swift": ["short"],
    "BotsScreen.swift": ["short"],
    "CodeAttachmentMenu.swift": ["opens testThePlus", "list"],
    "CodeHome.swift": ["list", "list", "list", "opens testANewSessionsChoices"],
    "CodeRoutines.swift": ["list"],
    "CodeSessionHeader.swift": ["opens testTheSessionsMenu", "opens testTheSessionsMenu"],
    "ComposerControls.swift": ["list", "list"],
    "ComposerView.swift": ["opens testThePlusOverTheKeys", "short"],
    "ConfirmSessionDeletion.swift": ["short"],
    "DaybreakConnection.swift": ["list"],
    "InstalledPlugin.swift": ["short"],
    "LibraryView.swift": ["opens testTheLibrarysFilter", "short", "short"],
    "MessageHold.swift": ["opens testAHeldMessage"],
    "MessageReply.swift": ["short", "opens testAHeldAnswer"],
    "PagePointer.swift": ["short"],
    "SideChatsSheet.swift": ["short"],  # Rename and Delete. SideChatUITests opens it.
    "PageParts.swift": ["short"],  # Closes the tab that is held. SessionWorkUITests opens it.
    "PluginCatalogueScreen.swift": ["list"],
    "PrivateEntryCard.swift": ["short"],  # One sentence of help, no actions. PrivateEntryUITests opens it.
    "ProjectPages.swift": ["list"],
    "RailReorder.swift": ["short"],
    "RestWatch.swift": ["short", "short", "short", "short", "short", "short", "short"],  # Tests only: an empty page to measure beside ours. RestUITests opens it.
    "ScreenClipboardButton.swift": ["opens testTheWatchedScreensMore"],
    "ScreenSoundButton.swift": ["opens testTheWatchedScreensSound", "list"],
    "ScreenWatchScreen.swift": ["list"],
    "SessionTerminal.swift": ["list", "opens testTheTerminalsFunctionKeys", "short"],
    "SessionsSidebar.swift": ["opens testTheListsMenu", "opens testTheListsView", "opens testTheListsMenu", "opens testTheListsAccount"],
    "SettingsScreen.swift": ["list"],
    "WorkOverview.swift": ["short", "list"],
}


def menus(text):
    """How many menus a Swift source makes, comments left out."""
    return len(MENU.findall(re.sub(r"//[^\n]*|/\*.*?\*/", "", text, flags=re.S)))


class MenusTests(unittest.TestCase):
    def test_every_menu_has_its_row_or_its_reason(self):
        found = {}
        for path in sorted(VIEWS.rglob("*.swift")):
            n = menus(path.read_text())
            if n:
                found[path.name] = n
        self.assertEqual(found, {name: len(said) for name, said in MENUS.items()},
                         "a menu came or went: open it in SmallestPhoneUITests.swift, or say here why it needs no row")

    def test_the_rows_it_names_are_there(self):
        rows = set(re.findall(r"func (test\w+)\(", ROWS.read_text()))
        for name, said in MENUS.items():
            for one in said:
                with self.subTest(name):
                    self.assertTrue(one in ("short", "list") or one.removeprefix("opens ") in rows, one)

    def test_what_counts_as_a_menu(self):
        self.assertEqual(menus('Menu { a }\nMenu("More") { b }\n// Menu { }\nx.contextMenu { c }\nSessionMenu(groups: g)\nMenuOrder.fixed\nsomeMenu { }'), 4)


if __name__ == "__main__":
    unittest.main()
