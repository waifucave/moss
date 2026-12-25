package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phonecore.AskQuestion
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.Question
import com.waifucave.moss.phonecore.QuestionAnswer
import com.waifucave.moss.phonecore.QuestionEnd
import com.waifucave.moss.phonecore.QuestionOption
import com.waifucave.moss.phonecore.SessionItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Open-question fields from the phone core (`ItemKind.User.answersQuestion` and multi-part `ItemKind.QuestionAsked`)
 * reach Android's `ChatMessage` intact.
 */
class QuestionMappingTest {
    @Test fun userAnswerCarriesAnswersQuestionCallId() {
        val item = SessionItem(
            id = "s_luna#9",
            session = "s_luna",
            seq = 9uL,
            at = 2_000L,
            late = false,
            kind = ItemKind.User(text = "Taxes", device = null, answersQuestion = "ask_2", disposition = null, files = emptyList()),
        )
        val mapped = Typed.message(item, bot = true) { null }!!
        assertEquals(MessageRole.user, mapped.role)
        assertEquals("Taxes", mapped.text)
        assertEquals("ask_2", mapped.answersQuestion)

        val plain = Typed.message(
            item.copy(kind = ItemKind.User(text = "Hello", device = null, answersQuestion = null, disposition = null, files = emptyList())),
            bot = true,
        ) { null }!!
        assertNull(plain.answersQuestion)
    }

    /** The message the bot gets is written for the bot: the person sees what they answered, each answer under its question, and a skip as a skip. */
    @Test fun anAnswerShowsWhatThePersonGaveNotTheWordsWrittenForTheBot() {
        fun item(seq: Int, kind: ItemKind) = SessionItem("s#$seq", "s", seq.toULong(), 1L, false, kind)
        fun asked(id: String, vararg texts: String) = item(1, ItemKind.QuestionAsked(AskQuestion(id, texts.map { Question(it, null, emptyList(), false, null) }, 1uL, 1L)))
        fun resolved(id: String, end: QuestionEnd, vararg given: QuestionAnswer) = item(2, ItemKind.QuestionResolved(id, "user", end is QuestionEnd.Skipped, true, null, end, given.toList()))
        val records = QuestionRecords()
        fun said(id: String) = records.answered(Typed.message(item(3, ItemKind.User("My answers to your questions: ...", null, id, null, emptyList())), bot = true) { null }!!)

        assertEquals("the record isn't read yet", "My answers to your questions: ...", said("two").text)
        listOf(
            asked("two", "Which folder?", "What should it do?"), resolved("two", QuestionEnd.Answered, QuestionAnswer("What should it do?", "Anything", null), QuestionAnswer("Which folder?", "Work", "the newer one")),
            asked("one", "Which folder?"), resolved("one", QuestionEnd.Answered, QuestionAnswer("Which folder?", "Work", null)),
            asked("skip", "Which folder?"), resolved("skip", QuestionEnd.Skipped),
            asked("hidden", "Which\u202E folder?", "Now?"), resolved("hidden", QuestionEnd.Answered, QuestionAnswer("Which\u202E folder?", "Work", null), QuestionAnswer("Now?", "Yes", null)),
        ).forEach(records::note)
        assertEquals(listOf("Which folder?" to "Work\nthe newer one", "What should it do?" to "Anything"), said("two").answers!!.map { it.question to it.answer })
        assertEquals("Work", said("one").text)
        assertEquals("Which folder?", said("one").answersQuestionText)
        assertEquals("Skipped", said("skip").text)
        // A hidden character in a question is shown, as where it is asked, and its answer is still found.
        assertEquals(listOf("Which\\u{202E} folder?" to "Work", "Now?" to "Yes"), said("hidden").answers!!.map { it.question to it.answer })
        assertEquals("Which\\u{202E} folder?", said("hidden").answersQuestionText)
    }

    /** A coding session's answer comes with the end of its question; a bot's is the person's own message. */
    @Test fun aCodingSessionsAnswerComesWithTheEndOfItsQuestion() {
        fun over(toBot: Boolean, bot: Boolean) = Typed.message(SessionItem("c1#2", "c1", 2uL, 1L, false,
            ItemKind.QuestionResolved("q", "user", false, toBot, null, QuestionEnd.Answered, listOf(QuestionAnswer("Which\u202E one?", "Postgres", "the newer"), QuestionAnswer("When?", "Now", null)))), bot) { null }!!.question!!
        assertEquals(listOf("Which\\u{202E} one?" to "Postgres\nthe newer", "When?" to "Now"), over(toBot = false, bot = false).given!!.map { it.question to it.answer })
        assertNull(over(toBot = true, bot = false).given)
        assertNull(over(toBot = false, bot = true).given)
    }

    @Test fun multiPartQuestionAskedKeepsEveryPart() {
        val ask = AskQuestion(
            callId = "ask_multi",
            questions = listOf(
                Question("Which day?", "Day", listOf(QuestionOption("Mon", null, null), QuestionOption("Fri", null, null)), false, null),
                Question("What time?", "Time", listOf(QuestionOption("AM", null, null)), true, null),
            ),
            seq = 8uL,
            askedAt = 1_500L,
        )
        val item = SessionItem("s_luna#8", "s_luna", 8uL, 1_500L, false, ItemKind.QuestionAsked(ask))
        val mapped = Typed.message(item, bot = true) { null }!!
        val q = mapped.question!!
        assertEquals("ask_multi", q.callId)
        assertEquals(2, q.parts.size)
        assertEquals("Which day?", q.parts[0].text)
        assertEquals(listOf("Mon", "Fri"), q.parts[0].options)
        assertEquals("What time?", q.parts[1].text)
        assertEquals("Time", q.parts[1].header)
    }
}
