package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.MessageBox

/** What the sample session's agent takes after a `/`, and two messages that wait for the running turn's end in the session c1. */
object SampleMessageBox {
    val box = MessageBox(joins = true, compacts = true, sideChats = true, commands = listOf(
        MessageBox.Command("release-notes", "Write the notes for the next release from what changed", skill = true),
        MessageBox.Command("tidy-tests", "Put the tests of a folder in order", "which folder", skill = true),
        MessageBox.Command("init", "Look at the project and write down how to work in it"),
        MessageBox.Command("review", "Look the changes over for mistakes", "what to look at"),
    ))
    val waiting = listOf(MessageBox.Waiting(901, "Then run the whole file once more"),
        MessageBox.Waiting(902, "Put the two pictures in the description when it passes [Image #1] [Image #2]", images = 2))
}
