package com.waifucave.moss.phone

import androidx.compose.ui.text.input.TextFieldValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.EnvironmentRefused
import com.waifucave.moss.phone.model.FileSaved
import com.waifucave.moss.phone.model.SessionFile
import com.waifucave.moss.phone.model.FileStamp
import com.waifucave.moss.phone.model.readStampedFile
import com.waifucave.moss.phone.vm.FileEdit
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FileEditTest {
    private suspend fun FakeEngineClient.open(path: String = "notes.md") = requireNotNull(FileEdit.of(this, "c1", path, readStampedFile("c1", path)))
    private fun FakeEngineClient.words(path: String = "notes.md") = files.getValue(path).first.decodeToString()

    @Test fun aChangeIsSavedAndTheNextOneOnTopOfIt() = runBlocking {
        val c = FakeEngineClient()
        val edit = c.open()
        assertFalse(edit.dirty)
        edit.value = TextFieldValue("Ready")
        assertTrue(edit.dirty); assertTrue(edit.save()); assertFalse(edit.dirty)
        assertEquals("Ready", c.words())
        edit.value = TextFieldValue("Ready, twice")
        assertTrue(edit.save())
        assertEquals("Ready, twice", c.words())
    }

    @Test fun aFileThatChangedMeanwhileIsNotWrittenOverUntilThePersonSaysSo() = runBlocking {
        val c = FakeEngineClient()
        val edit = c.open()
        c.files["notes.md"] = "The agent's words".toByteArray() to 9L
        edit.value = TextFieldValue("Mine")
        assertFalse(edit.save())
        assertEquals(FileSaved.Not(gone = false), edit.clash)
        assertEquals("The agent's words", c.words()); assertTrue(edit.dirty)
        assertTrue(edit.save(replace = true))
        assertEquals("Mine", c.words()); assertNull(edit.clash)
    }

    @Test fun theNewVersionCanBeLoadedInstead() = runBlocking {
        val c = FakeEngineClient()
        val edit = c.open()
        c.files["notes.md"] = "The agent's words".toByteArray() to 9L
        edit.value = TextFieldValue("Mine")
        edit.save(); edit.reload()
        assertEquals("The agent's words", edit.value.text); assertFalse(edit.dirty); assertNull(edit.clash)
        edit.value = TextFieldValue("Both")
        assertTrue(edit.save()); assertEquals("Both", c.words())
    }

    @Test fun aFileThatIsGoneIsSaidAndCanBeSavedAgain() = runBlocking {
        val c = FakeEngineClient()
        val edit = c.open()
        c.files.remove("notes.md")
        edit.value = TextFieldValue("Mine")
        assertFalse(edit.save()); assertEquals(FileSaved.Not(gone = true), edit.clash)
        assertTrue(edit.save(replace = true)); assertEquals("Mine", c.words())
    }

    @Test fun aRefusalIsSaidInTheEnvironmentsOwnWordsAndTheChangeStays() = runBlocking {
        val why = "Laptop doesn't let another environment do this at its level"
        val c = FakeEngineClient()
        var refuses = true
        val away = object : EngineClient by c {
            override suspend fun saveSessionFile(id: String, path: String, bytes: ByteArray, was: FileStamp?): FileSaved =
                if (refuses) throw EnvironmentRefused(why) else c.saveSessionFile(id, path, bytes, was)
        }
        val edit = requireNotNull(FileEdit.of(away, "c1", "notes.md", c.readStampedFile("c1", "notes.md")))
        edit.value = TextFieldValue("Mine")
        assertFalse(edit.save())
        assertEquals(why, edit.refused); assertFalse(edit.failed); assertTrue(edit.dirty); assertEquals("Ready for review", c.words())
        refuses = false
        assertTrue(edit.save()); assertNull(edit.refused); assertEquals("Mine", c.words())
    }

    @Test fun aSaveThatGotNoAnswerSaysThatItMayStillWaitAndKeepsTheWords() = runBlocking {
        val c = FakeEngineClient()
        val slow = object : EngineClient by c {
            override suspend fun saveSessionFile(id: String, path: String, bytes: ByteArray, was: FileStamp?): FileSaved = FileSaved.Unanswered
        }
        val edit = requireNotNull(FileEdit.of(slow, "c1", "notes.md", c.readStampedFile("c1", "notes.md")))
        edit.value = TextFieldValue("Mine")
        assertFalse(edit.save())
        assertTrue(edit.unanswered); assertFalse(edit.failed); assertTrue(edit.dirty)
    }

    @Test fun aCardIsTheSavesOwnByItsFilesWholePathAlsoWhereTheNameHoldsAJoinedEmoji() {
        val family = "\uD83D\uDC69\u200D\uD83D\uDC67\uFE0F.md"
        // As the engine writes the path on its card.
        val card = saveCard("k", "home/Laptop/work/\uD83D\uDC69\uD83D\uDC67.md")
        assertTrue(card.asksToWrite("c1", "home/Laptop/work", family)); assertTrue(card.asksToWrite("c1", "home/Laptop/work/", family))
        assertFalse(card.asksToWrite("c2", "home/Laptop/work", family)); assertFalse(card.asksToWrite("c1", "home/Laptop", family)); assertFalse(card.asksToWrite("c1", "home/Laptop/work", "notes.md"))
    }

    @Test fun lineEndsAndTheMarkBeforeTheFirstWordStayAsTheyWere() = runBlocking {
        val c = FakeEngineClient()
        c.files["notes.md"] = "\uFEFFone\r\ntwo\r\n".toByteArray() to 1L
        val edit = c.open()
        assertEquals("one\ntwo\n", edit.value.text)
        edit.value = TextFieldValue("one\n2\n")
        assertTrue(edit.save()); assertEquals("\uFEFFone\r\n2\r\n", c.words())
        // Lines that end in two ways are left alone.
        c.files["notes.md"] = "one\r\ntwo\n".toByteArray() to 5L
        assertEquals("one\r\ntwo\n", c.open().value.text)
    }

    @Test fun whatIsNoTextOrTooLargeIsNotEdited() {
        val c = FakeEngineClient()
        fun edit(bytes: ByteArray) = FileEdit.of(c, "c1", "a", SessionFile(bytes, FileStamp(bytes.size.toLong(), 1)))
        assertNull(edit(byteArrayOf(1, 0, 2)))
        assertNull(edit(byteArrayOf(-1, -2)))
        assertNull(edit(ByteArray(FileEdit.MOST + 1) { 'a'.code.toByte() }))
        assertEquals("", edit(ByteArray(0))?.value?.text)
    }

    @Test fun whatIsUnsavedStaysWhileThePanelIsClosedAndGoesWhenItIsDropped() = runBlocking {
        val c = FakeEngineClient()
        val sessions = SessionsListModel(c)
        val file = c.readStampedFile("c1", "notes.md")
        assertTrue(sessions.beginEdit("c1", "notes.md", file))
        sessions.edit("c1", "notes.md")!!.value = TextFieldValue("Half")
        assertTrue(sessions.beginEdit("c1", "notes.md", file))
        assertEquals("Half", sessions.edit("c1", "notes.md")!!.value.text)
        assertNull(sessions.edit("c2", "notes.md"))
        sessions.endEdit("c1", "notes.md")
        assertNull(sessions.edit("c1", "notes.md"))
    }
}
