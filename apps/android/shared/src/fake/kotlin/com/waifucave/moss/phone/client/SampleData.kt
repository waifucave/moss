package com.waifucave.moss.phone.client

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import com.waifucave.moss.phone.model.*
import java.io.ByteArrayOutputStream
import java.io.File

/** Sample data shaped like the engine's payloads: the iPhone fake's, value for value. Not real people, bots or paths. */
object SampleData {
    /** A fixed "now" (2026-11-24 10:00 UTC) so pictures and tests never depend on the clock. */
    const val now: Long = 1_795_600_800_000
    fun ago(seconds: Long): Long = now - seconds * 1000

    const val computerName = "Studio"
    const val phoneName = "Phone"

    val bots: List<Bot> = listOf(
        Bot("alpha", "Alpha", model = "fireworks/kimi-k3", effort = "medium", face = BotFaceSpec(color = "coral"), state = BotState.idle, computer = computerName, mainSession = "s_alpha"),
        Bot("luna", "Luna", model = "anthropic/claude-sonnet", state = BotState.thinking, computer = computerName, mainSession = "s_luna"),
        Bot("juniper", "Juniper", model = "openai/gpt-5", state = BotState.idle, computer = computerName, mainSession = "s_juniper"),
        Bot("pip", "Pip", face = BotFaceSpec(shape = "drop", color = "sky"), state = BotState.idle, computer = computerName, mainSession = "s_pip"),
        Bot("marlow", "Marlow", state = BotState.asleep, mainSession = "s_marlow"),
        Bot("sorrel", "Sorrel", state = BotState.paused, computer = computerName, mainSession = "s_sorrel"),
        Bot("tansy", "Tansy", state = BotState.idle, computer = computerName, mainSession = "s_tansy"),
        Bot("ember", "Ember", state = BotState.idle, computer = computerName, mainSession = "s_ember"),
        Bot("wren", "Wren", state = BotState.idle, computer = computerName, mainSession = "s_wren"),
        Bot("fig", "Fig", state = BotState.idle, computer = computerName, mainSession = "s_fig"),
        Bot("briar", "Briar", state = BotState.idle, computer = computerName, mainSession = "s_briar"),
    )

    private fun last(text: String, from: BotSummary.From, at: Long) = BotSummary.Last(text, from, at)
    val summaries: List<BotSummary> = listOf(
        BotSummary("alpha", last("The deploy finished. Nothing needed a retry.", BotSummary.From.bot, ago(240)), unread = true),
        BotSummary("luna", last("Looking through this week's receipts", BotSummary.From.note, ago(30)), unread = false),
        BotSummary("juniper", last("Thanks, that is the one I wanted.", BotSummary.From.user, ago(3 * 3600)), unread = false),
        BotSummary("pip", last("Your 3 pm is moved to Thursday.", BotSummary.From.bot, ago(26 * 3600)), unread = true),
        BotSummary("marlow", last("I will pick this up when Studio is on.", BotSummary.From.bot, ago(3 * 86400)), unread = false),
        BotSummary("sorrel", null, unread = false),
        BotSummary("tansy", last("Booked the table for four.", BotSummary.From.bot, ago(5 * 86400)), unread = false),
        BotSummary("ember", last("Outreach drafts queued for approval.", BotSummary.From.bot, ago(2 * 3600)), unread = true),
        BotSummary("wren", last("The weekly numbers are in the sheet.", BotSummary.From.bot, ago(4 * 86400)), unread = false),
        BotSummary("fig", last("I moved the invoices to the shared folder.", BotSummary.From.bot, ago(6 * 86400)), unread = false),
        BotSummary("briar", last("Nothing new in the inbox since Friday.", BotSummary.From.bot, ago(9 * 86400)), unread = false),
    )

    /** Names longer than their rows (scenario longNames): two bots and three sessions. */
    val longNameBots: List<Bot> = listOf(
        Bot("longbot", "Quarterly Receipts And Travel Planning Helper", model = "fireworks/kimi-k3", face = BotFaceSpec(color = "sky"), state = BotState.idle, computer = computerName, mainSession = "s_longbot"),
        Bot("longbot2", "Marlowe The Keeper Of Every Archive", state = BotState.idle, computer = computerName, mainSession = "s_longbot2"),
    )
    val longNameSummaries: List<BotSummary> = listOf(
        BotSummary("longbot", last("Three receipts are still missing a date.", BotSummary.From.bot, ago(300)), unread = true),
        BotSummary("longbot2", last("Filed.", BotSummary.From.bot, ago(900)), unread = false),
    )
    val longNameSessions: List<SessionRow> = listOf(
        SessionRow("ln1", computer = computerName, title = "Move the whole settings page to the new form component and delete the old form folder afterwards", status = SessionStatus.prompting,
            startedAt = ago(1500), updatedAt = ago(30), backend = "claude-code", model = "claude-opus", root = "home/Studio/moss", branch = "lane/settings-form-with-a-long-branch-name"),
        SessionRow("ln2", computer = computerName, title = "Why does the pairing test fail one run in five on a busy runner", status = SessionStatus.prompting,
            startedAt = ago(1400), updatedAt = ago(60), backend = "codex", model = "gpt-5-codex", root = "home/Studio/moss"),
        SessionRow("ln-ar", computer = computerName, title = "مراجعة التغييرات في الملفات وإعداد تقرير مفصل عن نتائج الاختبارات في كل بيئة قبل نشر الإصدار الجديد", status = SessionStatus.idle, startedAt = ago(1600), updatedAt = ago(1200), backend = "codex", model = "gpt-5-codex", root = "home/Studio/moss"),
        SessionRow("ln3", computer = "Mac mini", title = "A short one", status = SessionStatus.idle, startedAt = ago(5000), updatedAt = ago(4000),
            backend = "gemini", model = "gemini-pro", root = "home/Mac mini/tools"),
    )

    /** A conversation of two messages: the person's, and the reply. */
    fun shortChat(role: MessageRole): List<ChatMessage> = listOf(
        ChatMessage("sc1", MessageRole.user, "Can you check the docs for the same typo?", ago(600)),
        ChatMessage("sc2", role, "Yes. I found it in two pages and fixed both.", ago(560)),
    )

    /** Commands, paths and links inside sentences (the iPhone's `codeWords`). */
    val codeWords: List<ChatMessage> = listOf(
        ChatMessage("cw1", MessageRole.user, "Did the tests pass?", ago(600)),
        ChatMessage("cw2", MessageRole.agent, """
            I ran `bun test` in `packages/core` and all of it passed.

            The [review notes](https://example.com/review) say why, and `docs/pairing.md` has the steps.

            - Run `pnpm install` once.
            - Then open [the guide](https://example.com/guide) before you change `settings.json`.
        """.trimIndent(), ago(560)),
    )

    /** The bots the person pinned: the phone keeps this itself (the engine has no such field). */
    val pinned: List<String> = listOf("luna", "juniper", "tansy")

    /**
     * A conversation with a question closed each way the phone draws, as the engine's log has them: each asked, then a
     * record that closes it (folded onto the asked row by the screen), and one closed record whose question came earlier.
     */
    val questionEnds: List<ChatMessage> = run {
        fun asked(n: Int, text: String) = ChatMessage("qa$n", MessageRole.question, text, ago(3000L - n * 300),
            question = AskedQuestion("call_$n", text = text, options = listOf("This week", "Next week")))
        fun closed(n: Int, state: QuestionState) = ChatMessage("qc$n", MessageRole.question, "", ago(2990L - n * 300),
            question = AskedQuestion("call_$n", text = "", state = state, closing = true))
        listOf(
            asked(1, "Shall I book the dentist?"), closed(1, QuestionState.Answered),
            asked(2, "Which calendar should this go in?"), closed(2, QuestionState.AnsweredByPlugin("calendar-sync")),
            asked(3, "Do you want a reminder the day before?"), closed(3, QuestionState.Skipped),
            asked(4, "Should I move the call to Friday?"), closed(4, QuestionState.Withdrawn),
            asked(5, "Can I send the invoice now?"), closed(5, QuestionState.EngineStopped),
            asked(6, "Archive last month's receipts?"), closed(6, QuestionState.Closed),
        )
    }

    private const val PLAN_TEXT = """## Dark mode for the settings page

1. Move the colours of `settings.css` onto the theme's tokens. Today eleven of them are written out.
2. Follow the system's choice, with a switch for **Light**, **Dark** and **System**.
3. Test both, and take pictures of every tab.
4. Read every tab once with a screen reader, and mend what it says of the switch.
5. Look for colours written out on the other pages, and list them. Mending those is a piece of its own.
6. Say in the release notes where the switch is.

The page's layout stays as it is. What I am least sure of: the charts keep colours of their own, and two of them can't be read on a dark ground. I would give them a light panel for now."""
    /** A coding session's finished plan, waiting; and one the person sent back with words. */
    val plan = AskQuestion("ask_plan", listOf(AskQuestion.Part("Plan", "Start with this plan?", listOf(AskQuestion.Option("Start"), AskQuestion.Option("Keep planning")), plan = PLAN_TEXT)))
    val codePlan: List<ChatMessage> = run {
        val part = AskedQuestion.Part("Plan", "Start with this plan?", listOf("Start", "Keep planning"), plan = PLAN_TEXT)
        listOf(
            ChatMessage("p1", MessageRole.user, "Give the settings page a dark mode", ago(900)),
            ChatMessage("p2", MessageRole.question, part.text, ago(700), question = AskedQuestion("call_plan", text = part.text, parts = listOf(part))),
            ChatMessage("p3", MessageRole.question, "", ago(640), question = AskedQuestion("call_plan", text = "", state = QuestionState.Answered, closing = true, given = listOf(QuestionAnswer(part.text, "Look at the charts too.")))),
            ChatMessage("p4", MessageRole.agent, "I looked at the charts as well. Here is the plan again, with them in it.", ago(600)),
        )
    }

    /** A turn that ended with a card (`SessionRow.closing`): its last words hold the question too. */
    fun closingTurn(japanese: Boolean): List<ChatMessage> = if (japanese) listOf(
        ChatMessage("k1", MessageRole.user, "散歩コースの冊子を印刷できるようにして", ago(900)),
        ChatMessage("k2", MessageRole.agent, "十二のコースすべてに地図とルートカードが付きました。試し刷りも問題ありません。索引はまだ空のままです。索引は距離順にまとめますか？", ago(600)),
    ) else listOf(
        ChatMessage("k1", MessageRole.user, "Get the walking guide ready to print", ago(900)),
        ChatMessage("k2", MessageRole.agent, "All twelve walks have a map and a route card now, and the proof prints cleanly. The index is still empty. Should I group it by distance?", ago(600)),
    )
    fun withClosing(row: SessionRow, japanese: Boolean): SessionRow = row.copy(
        title = if (japanese) "散歩コースの冊子" else "Walking guide", status = SessionStatus.idle, waiting = null, needsYou = NeedsYou(0, 1),
        closing = if (japanese) ClosingCard("card_k", "十二のコースすべてに地図とルートカードができ、試し刷りも問題ありません。索引はまだ空のままです。", "索引は距離順にまとめますか？", listOf("距離順にまとめる", "出発地点ごとにまとめる", "索引なしで印刷する", "あとで決める"))
        else ClosingCard("card_k", "All twelve walks have a map and a route card, and the proof prints cleanly. The index is still empty.", "Group the index by distance?", listOf("Group by distance", "By starting point")),
    )

    /** Questions of a coding session that are over, each way the phone draws them. */
    val codeQuestionsOver: List<ChatMessage> = run {
        val where = AskedQuestion.Part("Computers", "Which environments should run the nightly backup?", listOf("Studio", "Laptop", "Cloud environment"), multi = true)
        val time = AskedQuestion.Part("Time", "The nightly backup takes about an hour and the photos are copied before it. When should it start, so that both are done before you sit down to work?", listOf("At two (Recommended)", "At four", "Only at weekends"))
        fun over(n: Int, parts: List<AskedQuestion.Part>, state: QuestionState, vararg answers: Pair<AskedQuestion.Part, String>) = listOf(
            ChatMessage("ca$n", MessageRole.question, parts[0].text, ago(3000L - n * 300), question = AskedQuestion("call_c$n", text = parts[0].text, parts = parts)),
            ChatMessage("cc$n", MessageRole.question, "", ago(2990L - n * 300), question = AskedQuestion("call_c$n", text = "", state = state, closing = true, given = answers.map { QuestionAnswer(it.first.text, it.second) })))
        over(1, listOf(time), QuestionState.Answered, time to "At two (Recommended)") +
            over(2, listOf(where, time), QuestionState.Answered, where to "Studio, Laptop, the old one in the attic", time to "After the photos, and only when the laptop is at home") +
            over(3, listOf(where, time), QuestionState.Answered, time to "At four") +
            over(4, listOf(where), QuestionState.Skipped) +
            over(5, listOf(where), QuestionState.Withdrawn) +
            over(6, listOf(time), QuestionState.Answered, time to "Not at a fixed hour. " + "First the photos, then the documents, and the rest only when both are done and nothing else runs. ".repeat(6).trim())
    }

    /** A reply with every Markdown block the phone draws, for the screen pictures. */
    const val MARKDOWN_REPLY = "## Deploy summary\n\nThe **docs fix** is out, and *nothing* needed a retry. Details at [the notes](https://example.com/notes), or `moss status`.\n\n" +
        "- Checks passed\n  - lint\n  - tests\n- Build folder cleared\n\n1. Review the notes\n2. Tell me if it looks wrong\n\n" +
        "> One approval is still waiting.\n\n```sh\nmoss deploy --channel stable --notes ./release-notes.md --verbose\n```"

    // Replies with interface (scenario visualReply): the desktop gallery's programs (plugins/moss/plugins/conversation/gallery/fixtures.ts).

    val visualTrip = """
        root = Card([header, table, chart, choose])
        header = CardHeader("Three weekends in May", "Forecast and prices for two")
        table = Table(["Weekend", "Sun", "Rain", "Price"], [["May 3", "6 h", "10%", 420], ["May 10", "4 h", "35%", 380], ["May 17", "7 h", "5%", 455]])
        chart = BarChart(["May 3", "May 10", "May 17"], [Series("Sun (h)", [6, 4, 7]), Series("Rain (%)", [10, 35, 5])], "Sun and rain")
        choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Show more dates")])
    """.trimIndent()
    val visualForm = """
        root = Card([title, form])
        title = CardHeader("Your booking")
        form = Form("booking", [name, guests, room, extras, nights], Buttons([Button("Book", null, "primary")]))
        name = FormControl("Name", Input("name", "Your name"))
        guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two"), Option("3", "Three")], "How many?"))
        room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
        extras = FormControl("Extras", CheckBoxGroup("extras", [Option("bfast", "Breakfast"), Option("park", "Parking")]))
        nights = FormControl("Nights", Slider("nights", 1, 7, 1))
    """.trimIndent()
    val visualTip = """
        ${'$'}bill = 84
        ${'$'}tip = 15
        root = Card([bill, tip, total, trend])
        bill = FormControl("Bill", Input("bill", "0", "number", ${'$'}bill))
        tip = FormControl("Tip %", Slider("tip", 0, 30, 1, ${'$'}tip))
        total = Stat("Each of two pays", @Round(${'$'}bill * (1 + ${'$'}tip / 100) / 2, 2))
        trend = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Lunch", [12, 14, 11, 16, 15]), Series("Dinner", [28, 31, 25, 36, 40])], "This week")
    """.trimIndent()
    val visualFallback = """
        root = Card([map])
        map = CoastMap("Brittany", 12)
    """.trimIndent()
    val visualChoice = """
        root = Card([header, days, choose, form])
        header = CardHeader("Three weekends in May", "Forecast and prices for two")
        days = List([ListItem("May 3", "6 h sun, 10% rain"), ListItem("May 10", "4 h sun, 35% rain"), ListItem("May 17", "7 h sun, 5% rain")])
        choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Docs", @OpenUrl("https://example.com/coast"))])
        form = Form("booking", [name, guests, room], Buttons([Button("Book", null, "primary")]))
        name = FormControl("Name", Input("name", "Your name"))
        guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two")], "How many?"))
        room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
    """.trimIndent()

    private fun fenced(program: String) = "```openui-lang\n$program\n```"

    /** A conversation whose replies draw interface; `role` is the replies' (a bot's or a coding agent's). */
    /** Every warning there is, in the engine's words. */
    fun warningConversation(): List<ChatMessage> {
        fun card(id: String, at: Long, warning: Warning, text: String) = ChatMessage(id, MessageRole.note, text, at, warning = warning)
        return listOf(
            ChatMessage("w1", MessageRole.bot, "The 9:40 leaves from platform 3.", ago(900)),
            ChatMessage("w2", MessageRole.user, "Is it still on time?", ago(600)),
            card("w3", ago(590), Warning.modelEnded, "Claude Opus 5 has ended. Claude Opus 5.6 answers from now on."),
            card("w4", ago(580), Warning.localModel, "No internet: answered by Gemma on this environment. Your own model is back when the connection is."),
            card("w5", ago(400), Warning.plan, "95 % of your Claude plan is used, so the routines your bots made by themselves wait until it is new (Fri, 1 Jan 2027, 18:00). Everything else goes on."),
            card("w6", ago(200), Warning.allowance, "MOSS Cloud is used up for today. This waits until tomorrow at 01:00, or goes on now with another model: the local model, an API key or a sign-in, in Settings."),
            card("w7", ago(100), Warning.internet, "No internet. This is sent when the connection is back."),
        )
    }

    /**
     * Four "Command approval" notes as the engine's log has them (the structured `approval`; the label and words are the ones
     * written for the bot, which the phone doesn't show): allowed, finished with exit 0, finished with exit 2, declined.
     */
    fun approvalConversation(): List<ChatMessage> {
        fun note(id: String, at: Long, approval: CommandApproval) =
            ChatMessage(id, MessageRole.note, "Command approval: Approved: run it now; this approval is for exactly this command.", at, approval = approval)
        return listOf(
            ChatMessage("a1", MessageRole.user, "Install ffmpeg, then build the site and push it.", ago(900)),
            ChatMessage("a2", MessageRole.bot, "I need your OK to install ffmpeg first.", ago(890)),
            note("a3", ago(850), CommandApproval(CommandApproval.Outcome.Allowed, command = "brew install ffmpeg")),
            note("a4", ago(700), CommandApproval(CommandApproval.Outcome.Finished, exitCode = 0, command = "brew install ffmpeg")),
            ChatMessage("a5", MessageRole.bot, "ffmpeg is in. Building the site now.", ago(690)),
            note("a6", ago(500), CommandApproval(CommandApproval.Outcome.Finished, exitCode = 2,
                command = "npm run build -- --config ./site/config.production.json --out ./dist --clean --minify --sourcemap --report ./reports/build-report.html")),
            ChatMessage("a7", MessageRole.bot, "The build failed. I would like to push what is there anyway.", ago(480)),
            note("a8", ago(300), CommandApproval(CommandApproval.Outcome.Declined, command = "git push --force origin main")),
            ChatMessage("a9", MessageRole.bot, "Understood, I will leave it unpushed.", ago(290)),
        )
    }

    fun visualConversation(role: MessageRole): List<ChatMessage> = listOf(
        ChatMessage("v1", MessageRole.user, "Which weekend in May is best for the coast? Then help me book it.", ago(900)),
        ChatMessage("v2", role, "Here are the three May weekends side by side:\n\n${fenced(visualTrip)}\n\nMay 17 has the most sun and the least rain. When you've picked, fill this in:\n\n${fenced(visualForm)}", ago(880)),
        ChatMessage("v3", MessageRole.user, "And split the dinner bill?", ago(700)),
        ChatMessage("v4", role, "Move the tip and it adds up as you go:\n\n${fenced(visualTip)}", ago(690)),
        ChatMessage("v5", MessageRole.user, "Show me a map of the coast.", ago(500)),
        ChatMessage("v6", role, "I can't draw a map here, so here is the program as written:\n\n${fenced(visualFallback)}\n\nThe towns, north to south: Saint-Malo, Dinard, Erquy.", ago(490)),
        ChatMessage("v7", MessageRole.user, "Which one should I book?", ago(120)),
        ChatMessage("v8", role, "Pick a weekend, or fill in the booking:\n\n${fenced(visualChoice)}", ago(110)),
    )

    // Replies whose cards wear colour (scenario cardColours): the trip card of the desktop's gallery for three bots, a chart in a bot's
    // colours, one in the colours an agent picked, and a text card with bold, italic, code and a link.
    val colourLines = """
        root = Card([header, chart])
        header = CardHeader("Steps this week", "Three people, one week")
        chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400]), Series("Ben", [3100, 3600, 4800, 4400, 5200]), Series("Caro", [2500, 2900, 3300, 3000, 3900])], "Steps")
    """.trimIndent()
    val colourPicked = """
        root = Card([header, chart, best, choose])
        header = CardHeader("Steps this week", "Colours picked by the agent")
        chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400], "ember"), Series("Ben", [3100, 3600, 4800, 4400, 5200], "violet"), Series("Caro", [2500, 2900, 3300, 3000, 3900], "lagoon")], "Steps")
        best = Stat("Best day", 7000, "ember")
        choose = Buttons([Button("Show Ben", null, "primary", "violet"), Button("Show Caro", null, "secondary", "lagoon")])
    """.trimIndent()
    val colourText = """
        root = Card([header, notes, heads, rows])
        header = CardHeader("Release notes", "Version 2.4")
        notes = TextContent("Fixed **three crashes**, made *search* faster and renamed the `--fast` flag. Read the [changelog](https://example.com/changelog) for the rest.")
        heads = Callout("Heads up", "Run `moss update` once, then restart.", "warning")
        rows = List([ListItem("**Search** is faster", "now under *50 ms* on a cold start"), ListItem("A [new theme](https://example.com/theme)", "set in `Settings`")])
    """.trimIndent()

    /** A conversation of the card-colours pictures: the trip card, and (as `extra`) one more reply with its own id. */
    fun cardColoursConversation(role: MessageRole, extra: ChatMessage? = null): List<ChatMessage> = listOfNotNull(
        ChatMessage("t1", MessageRole.user, "Which weekend in May is best for the coast?", ago(900)),
        ChatMessage("t2", role, "Here are the three May weekends side by side:\n\n${fenced(visualTrip)}", ago(880)),
        extra,
    )

    /** The warnings behind the bell, one of each for all the bots. */
    val warningNotices: List<EngineNotice> = listOf(
        EngineNotice("nw1", "No internet", at = ago(100), warning = Warning.internet, said = "What you write is sent when the connection is back."),
        EngineNotice("nw2", "MOSS Cloud is used up for today", at = ago(200), warning = Warning.allowance, said = "Your messages wait until tomorrow at 01:00, or go on now with another model: the local model, an API key or a sign-in, in Settings."),
        EngineNotice("nw3", "95 % of your Claude plan is used", at = ago(400), warning = Warning.plan, said = "The routines your bots made by themselves wait until it is new (Fri, 1 Jan 2027, 18:00). Everything else goes on."),
        EngineNotice("nw4", "The local model answers", at = ago(580), warning = Warning.localModel, said = "No internet: Gemma answers on this environment. Your own model is back when the connection is."),
        EngineNotice("nw5", "Claude Opus 5 has ended", at = ago(590), warning = Warning.modelEnded, said = "Claude Opus 5.6 answers from now on."),
    )

    /** Engine notices as the desktop would list them: one from a plugin, one said 3 times, one with "and 2 more", newest first. */
    val notices: List<EngineNotice> = listOf(
        EngineNotice("n3", "This reply couldn't be spoken. The voice service needs a working key or sign-in. Check Voice in Settings.", first = ago(600), at = ago(120)),
        EngineNotice("n2", "Two relays are on, so MOSS keeps no mail for your environments that are off. Turn one off.", first = ago(7200), at = ago(1800), count = 3),
        EngineNotice("n1", "Your theme and text size were changed on two of your environments at about the same time; the ones from the environment shown are kept.", names = "\"Laptop\"", more = 2,
            told = Told("said.yourWereChangedOnTwoOf", mapOf("a" to "theme and text size")), first = ago(86400), at = ago(5400), seen = true),
    )

    /**
     * A coding session's reasoning rows (`thinking` scenario): one titled by the provider's action and done, one done with no
     * title, one the provider kept hidden, and one still running with a title longer than its row. The iPhone's, value for value.
     */
    fun thinkingConversation(): List<ChatMessage> {
        fun row(at: Long, block: ThinkingBlock) = ChatMessage(ThinkingBlock.messageId("c1", block.blockId), MessageRole.thinking, "", at, thinking = block)
        return listOf(
            ChatMessage("t1", MessageRole.user, "The pairing test fails about one run in five. Find out why.", ago(1790)),
            row(ago(1700), ThinkingBlock("th1", live = false, title = "Reading the pairing test and its fixtures",
                text = "The test sends the pairing words and then waits 200 ms before it checks them.\n\nOn a busy runner the words can arrive later than that, which would explain one failure in five.",
                durationMs = 6_200)),
            ChatMessage("t2", MessageRole.agent, "The test waits a fixed 200 ms for the words to arrive. On a busy runner they come later. I will wait for the event instead.", ago(1500)),
            row(ago(1000), ThinkingBlock("th2", live = false, hidden = true, durationMs = 3_000)),
            ChatMessage("t3", MessageRole.note, "Edited pairing.test.ts", ago(900)),
            row(ago(300), ThinkingBlock("th3", live = false, text = "Fifty runs should be enough to see a one-in-five failure if it is still there.", durationMs = 41_000)),
            ChatMessage("t4", MessageRole.agent, "Fixed in the test; running it fifty times now.", ago(120)),
            row(ago(60), ThinkingBlock("th4", live = true, title = "Checking that all fifty runs pass before the timeout and the retry budget run out")),
        )
    }

    /** A coding session's quiet lines (`quietLines` scenario), as a session's log tells them. The iPhone's, value for value. */
    fun quietLines(): List<ChatMessage> {
        fun ended(n: Int, title: String, end: FinishedTask.End, task: String, at: Long) = quietLine(QuietLine.Ended(FinishedTask(title, end), task), "c1#$n", ago(at))
        return listOf(
            ChatMessage("c1#1", MessageRole.user, "Check the orchard packing lists", ago(900)),
            quietLine(QuietLine.Began, "c1#2", ago(899)),
            ChatMessage("c1#3", MessageRole.agent, "The three checks have started.", ago(880)),
            quietLine(QuietLine.Compacted(317_842), "c1#4", ago(400)),
            ChatMessage("c1#5", MessageRole.user, "Read the harvest notes", ago(16)),
            quietLine(QuietLine.Began, "c1#6", ago(15)),
            quietLine(QuietLine.Connection, "c1#7", ago(12)),
            ended(8, "Check the labels on the spring pear harvest", FinishedTask.End.failed, "labels", 10),
            ended(9, "Count the empty crates", FinishedTask.End.completed, "crates", 9),
            ended(10, "Weigh the pear baskets", FinishedTask.End.completed, "baskets", 8),
            ChatMessage("c1#11", MessageRole.note, "Two labels were missing from crate 4.", ago(7), reportOf = "labels"),
        )
    }

    /** A conversation with a message waiting for the next turn, one dropped with the engine's reason, and one the person's Stop dropped. */
    fun deliveryConversation(role: MessageRole): List<ChatMessage> = listOf(
        ChatMessage("d1", MessageRole.user, "Can you ship the docs fix tonight?", ago(900)),
        ChatMessage("d2", role, "Yes. I will run the checks first and tell you when it is out.", ago(880)),
        ChatMessage("d3", MessageRole.user, "Also bump the version after that.", ago(300), delivery = Delivery.Queued),
        ChatMessage("d4", MessageRole.user, "And post the notes in the team channel.", ago(240),
            delivery = Delivery.NotDelivered("its turn failed")),
        ChatMessage("d5", MessageRole.user, "Then archive the old branch.", ago(120),
            delivery = Delivery.NotDelivered(DeliveryWords.stoppedBeforeRunWhy)),
        ChatMessage("d6", MessageRole.note, DeliveryWords.interrupted, ago(100), forBot = true),
        ChatMessage.agentNotStarted("d7", "codex", "The tool was refused: the person declined it.", ago(60)),
    )

    fun conversation(bot: String): List<ChatMessage> = when (bot) {
        "wren" -> listOf(
            ChatMessage("wren-1", MessageRole.bot, "**Two updates** before the team meeting.\n\n- The release checks passed.\n- Three new issues need review.\n\nRead the [weekly report](https://example.com/report).", ago(240)),
        )
        "alpha" -> listOf(
            ChatMessage("m1", MessageRole.user, "Can you ship the docs fix tonight?", ago(3900)),
            ChatMessage("m2", MessageRole.bot, "Yes. I will run the checks first and tell you when it is out.", ago(3880)),
            ChatMessage("m3", MessageRole.note, "Ran the checks on Studio", ago(3000)),
            ChatMessage("m4", MessageRole.bot, "The deploy finished. Nothing needed a retry.", ago(240)),
            ChatMessage("m5", MessageRole.user, "Great. Anything waiting on me?", ago(200), device = "Laptop"),
            ChatMessage("m6", MessageRole.bot, "One approval is waiting: I would like to clear the old build folder.", ago(150)),
            ChatMessage("m7", MessageRole.bot, "The release notes are written up at https://example.com/notes", ago(140)),
            ChatMessage("m8", MessageRole.bot, "", ago(130), file = ChatFile("Release notes.pdf", "12 pages · 1.2 MB")),
            ChatMessage("m9", MessageRole.bot, MARKDOWN_REPLY, ago(120)),
            ChatMessage.agentOpened("m9a", "c2", "claude-code", "Settings page", ago(119)),
            ChatMessage("m9b", MessageRole.bot, "I put Claude Code on the settings page.", ago(118)),
            // What the bot alone is told: an agent's message while it works, then each way it ends. Not in the chat.
            ChatMessage.agentMessage("m10", null, "Tests pass; opening the PR next.", ago(125), "s_agent_1")!!,
            ChatMessage.agentFinished("m11", "codex", AgentEnd.finished, "Fixed the login bug; PR #12.\n\n- 3 files changed\n- the tests pass", ago(120), "s_agent_1"),
            ChatMessage.agentFinished("m12", "claude-code", AgentEnd.finished, "", ago(115)),
            ChatMessage.agentFinished("m13", "opencode", AgentEnd.of("stopped"), "", ago(110)),
            ChatMessage.agentFinished("m14", "gemini", AgentEnd.of("sign-in"), "", ago(105)),
            ChatMessage.agentFinished("m15", "codex", AgentEnd.of("crashed"), "It ran out of memory while building.", ago(100)),
            ChatMessage.agentFinished("m16", "claude-code", AgentEnd.of("a-new-end"), "", ago(95)),
        )
        else -> {
            val name = bots.firstOrNull { it.id == bot }?.name ?: "Bot"
            listOf(ChatMessage("$bot-1", MessageRole.bot, "Hello, I am $name. What would you like to do?", ago(86400)))
        }
    }

    // Sessions, shaped as `session.list` serves them; root is `home/<Computer>/<project>`.
    /** The approval level each sample coding session keeps (`SessionView.level`). */
    val levels: Map<String, String> = mapOf("c1" to "accept-edits", "c2" to "ask-risky", "c3" to "ask", "c4" to "read-only")
    val sessions: List<SessionRow> get() = baseSessions.map { it.copy(level = levels[it.id]) }
    /** The sessions with two of them put under another: "c3" under "c2", and "c4" under "c3". */
    val nested: List<SessionRow> get() = sessions.map { row ->
        val over = mapOf("c3" to "c2", "c4" to "c3")[row.id]
        row.copy(needsYou = null, placed = over != null, under = over)
    }
    private val baseSessions: List<SessionRow> = listOf(
        SessionRow("c1", computer = computerName, title = "Fix the flaky pairing test", status = SessionStatus.prompting, startedAt = ago(1800), updatedAt = ago(20),
            backend = "claude-code", model = "claude-opus", root = "home/Studio/moss", branch = "lane/pairing", changes = 4),
        SessionRow("c2", computer = computerName, title = "Move the settings page to the new form", status = SessionStatus.idle, startedAt = ago(9000), updatedAt = ago(600),
            backend = "moss-code", model = "kimi-k3", root = "home/Studio/moss", branch = "settings-form", changes = 12, needsYou = NeedsYou(1, 0)),
        SessionRow("c3", computer = computerName, title = "Read the failing CI log", status = SessionStatus.idle, startedAt = ago(20000), updatedAt = ago(4000),
            backend = "codex", model = "gpt-5-codex", root = "home/Studio/moss", waiting = SessionWaiting(1, 0)),
        SessionRow("c4", computer = computerName, title = "Which colour for the new tag?", status = SessionStatus.idle, startedAt = ago(30000), updatedAt = ago(7200),
            backend = "claude-code", model = "claude-sonnet", root = "home/Studio/website", needsYou = NeedsYou(0, 1)),
        SessionRow("c5", computer = computerName, title = "Rebuild the landing page header", status = SessionStatus.idle, startedAt = ago(90000), updatedAt = ago(30000),
            backend = "gemini", model = "gemini-pro", root = "home/Studio/website", branch = "header", changes = 0),
        SessionRow("c6", computer = computerName, title = "Trim the install script", status = SessionStatus.stopped, startedAt = ago(200000), updatedAt = ago(100000),
            backend = "opencode", model = "kimi-k3", root = "home/Studio/tools"),
        SessionRow("c7", computer = computerName, title = "Notes from the review", status = SessionStatus.failed, startedAt = ago(300000), updatedAt = ago(250000),
            backend = "cursor", model = "auto", root = "home/Studio/tools"),
    )

    /** Questions waiting in a conversation, by session id. */
    /** A question as tall as a computer may send: ten lines, with tabs, and an option whose preview runs long. */
    val tallQuestion = AskQuestion("ask_tall", header = "Release", text = (1..10).joinToString("\n") { "Line $it of the question:\tthe environment's own words, kept as sent." },
        options = listOf(
            AskQuestion.Option("Ship it", "Build, sign and upload\nthe release now", preview = (1..30).joinToString("\n") { "step $it:\trun the release task number $it" }),
            AskQuestion.Option("Wait", "Keep it for tomorrow")))
    /** A call of two questions, each with its own options, answered together. */
    val severalQuestions = AskQuestion("ask_two", listOf(
        AskQuestion.Part("Day", "Which day suits you for the dentist?", listOf(AskQuestion.Option("Tuesday"), AskQuestion.Option("Thursday"))),
        AskQuestion.Part("Reminders", "Which reminders should I set?",
            listOf(AskQuestion.Option("The day before"), AskQuestion.Option("An hour before")), multiSelect = true),
    ))

    val questions: Map<String, AskQuestion> = mapOf(
        "side1" to AskQuestion("ask_side", header = "Runs", text = "Which runs do you mean?", options = listOf(
            AskQuestion.Option("The fifty that go on now"), AskQuestion.Option("The ones on the runner"))),
        "c4" to AskQuestion("ask_1", header = "Tag colour", text = "Which colour should the new tag have?", options = listOf(
            AskQuestion.Option("Green", "Matches the success states"), AskQuestion.Option("Amber", "Stands out on the white page"),
            AskQuestion.Option("Grey", "Quiet, like the other tags"))).copy(canSkip = true),
        "s_luna" to AskQuestion("ask_2", header = "Receipts", text = "Which folder should I keep this week's receipts in?", options = listOf(
            AskQuestion.Option("Receipts 2026"), AskQuestion.Option("Taxes"), AskQuestion.Option("A new folder"))),
    )

    fun sessionMessages(id: String): List<ChatMessage> = when (id) {
        "c1" -> listOf(
            ChatMessage("c1-1", MessageRole.user, "The pairing test fails about one run in five. Find out why.", ago(1790)),
            ChatMessage("c1-2", MessageRole.agent, "The test waits a fixed 200 ms for the words to arrive. On a busy runner they come later. I will wait for the event instead.", ago(1500)),
            ChatMessage("c1-3", MessageRole.note, "Edited pairing.test.ts", ago(900)),
            ChatMessage("c1-4", MessageRole.agent, "Fixed in the test; running it fifty times now.", ago(120)),
        )
        "c2" -> listOf(
            ChatMessage("c2-a", MessageRole.user, "Which settings pages still use the old form?", ago(20000)),
            ChatMessage("c2-b", MessageRole.agent, "Four of them: profile, billing, notifications and the API keys page.", ago(19500)),
            ChatMessage("c2-c", MessageRole.user, "Move them one by one and run the tests after each.", ago(19000)),
            ChatMessage("c2-d", MessageRole.agent, "Starting with profile. I will keep the old component until all four are done.", ago(18500)),
            ChatMessage("c2-1", MessageRole.user, "Move the settings page to the new form component.", ago(8900)),
            ChatMessage("c2-2", MessageRole.agent, "Done in 12 files. I want to delete the old form folder, which needs your approval.", ago(700)),
        )
        else -> listOf(ChatMessage("$id-1", MessageRole.agent, "Ready when you are.", ago(5000)))
    }

    /** The engine's provider-consent card (`bots/provider-consent.ts`): the provider whose key gets used is only in `host`. */
    val providerConsentCard = Card("card_9c8b7a6f", "change", computer = computerName, bot = "luna", origin = "user",
        issuedAt = ago(30), expiresAt = Long.MAX_VALUE, hash = "c".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("Let this bot use a provider its plugin chose?"),
            "what" to SealedValue.Text("This bot's plugin, not you, chose a model whose provider uses your stored key. A yes lets this bot use that provider with your key, and no other bot or provider."),
            "reason" to SealedValue.Text("You can choose the model yourself in the bot's settings instead: then nothing asks."),
            "source" to SealedValue.Code("luna"),
            "host" to SealedValue.Code("fireworks"),
            "command" to SealedValue.Code("fireworks/kimi-k3"),
        ),
        options = listOf(CardOption("deny", CardOption.Kind.deny, "No"), CardOption("approve", CardOption.Kind.approve, "Yes")),
    )

    /** A picture that costs money, as the engine makes its card: what it is given, whose pictures go where, and the price. */
    val pictureCard = Card("card_d4a30001", "tool", computer = computerName, session = "s_alpha", bot = "alpha", origin = "bot",
        issuedAt = now - 20_000, expiresAt = Long.MAX_VALUE, hash = "7".repeat(64),
        fields = mapOf("title" to SealedValue.Text("Use a tool"), "what" to SealedValue.Text("mcp__moss__GenerateImage"), "computer" to SealedValue.Text(computerName),
            "detail" to SealedValue.Code("{\n  \"prompt\": \"A red boat at dawn, soft light on the water\",\n  \"images\": [\n    \"file_harbour\"\n  ]\n}", "json"),
            "host" to SealedValue.ListOf(listOf("One of your pictures goes to Google.")),
            "source" to SealedValue.Rows(listOf(SealedValue.Row("Price", "About \$0.134"), SealedValue.Row("MOSS Pictures says", "Gemini 3 Pro Image from Google · 1 picture · about \$0.134")))),
        options = listOf(CardOption("allow", CardOption.Kind.approve, "Allow once"), CardOption("always", CardOption.Kind.approve, "Always allow", rememberAlways = true), CardOption("deny", CardOption.Kind.deny, "Deny")),
        say = CardSay("Alpha wants to spend money", labels = mapOf("detail" to "What it is given", "host" to "Leaves your environment", "source" to "What it costs", "what" to "Tool", "computer" to "Environment", "title" to "What"),
            always = "Always: Alpha may use Generate image from moss on $computerName, whatever it is given", said = setOf("title", "what", "computer"), title = "Use MOSS Pictures?",
            line = "Alpha wants to spend money with Generate image from moss on $computerName.", acts = listOf("detail", "host", "source")))
    /** The card with no internet, as the engine makes it (`local-model/card.ts`): its title, one sentence, Wait and Allow. */
    val looseCard = Card("card_loose0001", "plugin-ok", computer = computerName, origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "e".repeat(64),
        fields = linkedMapOf("title" to SealedValue.Text("Allow the plugin Harbour?"), "source" to SealedValue.Code("~/plugins/harbour")),
        options = listOf(CardOption("approve", CardOption.Kind.approve, "Allow"), CardOption("deny", CardOption.Kind.deny, "Deny")))

    val noInternetCard = Card("card_0ff1e001", "change", session = "s_alpha", bot = "alpha", origin = "user",
        issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "f".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("No internet. Use the local model instead?"),
            "what" to SealedValue.Text("LFM3-VL 2B answers until the connection is back."),
        ),
        options = listOf(CardOption("wait", CardOption.Kind.deny, "Wait"), CardOption("allow", CardOption.Kind.approve, "Allow")),
    )
    /** Whether a bot may use an app (`approvals/app-access.ts`), one that can run commands, and the mouse and keyboard. */
    private fun accessCard(n: Int, app: String, row: String, note: String? = null, access: String = "app"): Card {
        val ask = "Allow Alpha to use $app?"
        return Card("card_access000$n", "tool", computer = computerName, session = "s_alpha", bot = "alpha", origin = "bot", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "$n".repeat(64),
            fields = listOfNotNull("title" to SealedValue.Text(ask), "computer" to SealedValue.Text(computerName), note?.let { "reason" to SealedValue.Text(it) }).toMap(),
            options = listOf(CardOption("always", CardOption.Kind.approve, "Always allow"), CardOption("session", CardOption.Kind.approve, "Allow until MOSS restarts", more = true),
                CardOption("once", CardOption.Kind.approve, "Allow once", more = true), CardOption("refuse", CardOption.Kind.deny, "Refuse", more = true)),
            say = CardSay(ask, mapOf("title" to "Request", "computer" to "Environment", "reason" to "Good to know"), "Always allow counts for all bots and agents.", setOf("title", "computer")),
            access = access, accessRow = row)
    }
    val accessCards = listOf(accessCard(1, "Notebook", "opensky:com.example.notebook"), accessCard(2, "Shell", "opensky:com.example.shell", "This app can run commands."),
        accessCard(3, "your mouse and keyboard", "opensky:foreground", access = "foreground"))
    val unlockCard = accessCard(9, "", UNLOCK_ROW, access = "foreground").let { card ->
        val title = "Unlock Delta?"
        card.copy(fields = card.fields + ("title" to SealedValue.Text(title)),
            options = listOf(CardOption("unlock", CardOption.Kind.approve, "Unlock once"), CardOption("always", CardOption.Kind.approve, "Always allow"), CardOption("no", CardOption.Kind.deny, "Not now")),
            say = CardSay(title, card.say!!.labels, "Always allow counts for Alpha on Delta.", said = setOf("title", "computer"), title = title,
                line = "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.", acts = listOf("reason")))
    }
    /** A question of macOS that a bot needs answered (`approvals/question-card.ts`), and the card that says macOS wants the press at the Mac itself. */
    val questionCard = accessCard(8, "", QUESTION_ROW, access = "foreground").let { card ->
        val title = "Answer macOS on Studio?"
        card.copy(fields = card.fields + ("title" to SealedValue.Text(title)) + ("reason" to SealedValue.Text("Alpha: “I need it to run the tests you asked for.”")) +
            ("detail" to SealedValue.Text("macOS: “claude” is an app downloaded from the Internet. Are you sure you want to open it?")),
            options = listOf(CardOption("b0", CardOption.Kind.approve, "Cancel"), CardOption("b1", CardOption.Kind.approve, "Open"), CardOption("always", CardOption.Kind.approve, "Always allow"), CardOption("no", CardOption.Kind.deny, "Not now")),
            say = CardSay(title, mapOf("reason" to "Why", "detail" to "macOS asks"), "Always allow counts for Alpha on Studio. MOSS can then open programs and give them access to this Mac without asking you.",
                said = setOf("title", "computer"), title = title, line = "Alpha wants the answer “Open”.", acts = listOf("detail", "reason")))
    }
    val questionStaysCard = questionCard.let { card ->
        val title = "Press it at the Mac"
        card.copy(fields = card.fields - "reason" + ("title" to SealedValue.Text(title)), options = listOf(CardOption("ok", CardOption.Kind.deny, "OK")),
            say = card.say!!.copy(ask = title, always = null, title = title, line = "macOS wants this pressed at the Mac itself. The question is still on Studio's screen.", acts = listOf("detail")))
    }
    val unlockAbout = UnlockAbout("Delta", true, "0".repeat(24), "A".repeat(43))
    const val wrongPassword = "That isn't Delta's password. Nothing was typed."
    const val changedPassword = "The password kept on Delta is no longer right. Nothing was typed. Enter it again."

    /** The person's own browser, as the engine asks about it: the one card for it, and the two when it can't be used (`approvals/browser-choice.ts`). */
    private fun browserCard(n: Int, ask: String, note: String, row: String, vararg options: CardOption): Card {
        val card = accessCard(n, "Google Chrome", row, note)
        return card.copy(fields = card.fields + ("title" to SealedValue.Text(ask)), options = options.toList(), say = CardSay(ask, card.say!!.labels, null, setOf("title", "computer")))
    }
    val browserCards = listOf(
        accessCard(4, "Google Chrome", "opensky:com.google.Chrome"),
        browserCard(5, "Use MOSS's browser instead?", "You don't let bots and agents use Google Chrome. You can change that in Settings.", "opensky:com.google.Chrome",
            CardOption("builtin", CardOption.Kind.approve, "Use MOSS's browser"), CardOption("no", CardOption.Kind.deny, "Not now")),
        browserCard(6, "Allow MOSS to use Google Chrome?", "macOS asks you for two permissions first.", "opensky:browser-extension",
            CardOption("setup", CardOption.Kind.approve, "Set up access"), CardOption("builtin", CardOption.Kind.approve, "Use MOSS's browser"), CardOption("no", CardOption.Kind.deny, "Not now", more = true)),
    )
    /** Connecting the person's own apps on a Mac, and a service with a sign-in, as the engine sends them (`registry/ok-cards.ts`' `connectCard`). */
    val connectCards = listOf(
        Card("card_connect0007", "plugin-ok", computer = computerName, session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "7".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Connect Apple Calendar?"), "reason" to SealedValue.Text("macOS asks next, on Beta. Choose Allow Full Access."), "detail" to SealedValue.Text("Looks up, adds and changes your appointments, in every account your Mac has: Google, Outlook, iCloud. macOS names MOSS Connect when it asks: a part of MOSS, for this alone. This is on Beta."), "computer" to SealedValue.Text("Beta")),
            options = listOf(CardOption("approve", CardOption.Kind.approve, "Connect"), CardOption("deny", CardOption.Kind.deny, "Not now")),
            say = CardSay("Connect Apple Calendar?", mapOf("title" to "Request", "reason" to "Next", "detail" to "What it does"), said = setOf("computer", "title"), title = "Connect Apple Calendar?", line = "Alpha wants to find an evening when you are free.", acts = listOf("reason"), words = "Alpha wrote the reason above."),
            access = "app", accessRow = "connector:apple-calendar"),
        Card("card_connect0008", "plugin-ok", computer = computerName, session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "8".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Connect iMessage history?"), "reason" to SealedValue.Text("This switch lets MOSS Connect read your whole disk."), "detail" to SealedValue.Text("Reads the messages kept on your Mac. System Settings opens next, at Full Disk Access: switch on MOSS Connect there. The switch is for all your files; MOSS Connect reads only your messages. This is on Beta."), "computer" to SealedValue.Text("Beta")),
            options = listOf(CardOption("approve", CardOption.Kind.approve, "Connect"), CardOption("deny", CardOption.Kind.deny, "Not now")),
            say = CardSay("Connect iMessage history?", mapOf("title" to "Request", "reason" to "Next", "detail" to "What it does"), said = setOf("computer", "title"), title = "Connect iMessage history?", line = "Alpha wants to see what Lin wrote about Friday.", acts = listOf("reason"), words = "Alpha wrote the reason above."),
            access = "app", accessRow = "connector:imessage-history"),
        Card("card_connect0009", "plugin-ok", session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "9".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Connect Linear?"), "reason" to SealedValue.Text("You sign in at Linear next."), "detail" to SealedValue.Text("Finds, writes and updates your Linear issues, projects and comments.")),
            options = listOf(CardOption("approve", CardOption.Kind.approve, "Connect"), CardOption("deny", CardOption.Kind.deny, "Not now")),
            say = CardSay("Connect Linear?", mapOf("title" to "Request", "reason" to "Next", "detail" to "What it does"), said = setOf("computer", "title"), title = "Connect Linear?", line = "Alpha wants to read the issue you named.", acts = listOf("reason"), words = "Alpha wrote the reason above."),
            access = "app", accessRow = "connector:linear"),
        Card("card_connect0010", "plugin-ok", session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "a".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Set up Google?"), "reason" to SealedValue.Text("The steps are in Settings, Plugins, Google, on Beta."), "detail" to SealedValue.Text("Gmail, Google Calendar and Google Drive, through a Google app of your own. Google lets only registered apps in. Making one for yourself takes a few minutes and costs nothing. This is on Beta.")),
            options = listOf(CardOption("approve", CardOption.Kind.approve, "Set up"), CardOption("deny", CardOption.Kind.deny, "Not now")),
            say = CardSay("Set up Google?", mapOf("title" to "Request", "reason" to "Next", "detail" to "What it does"), said = setOf("computer", "title"), title = "Set up Google?", line = "Alpha wants to read your calendar for tomorrow.", acts = listOf("reason"), words = "Alpha wrote the reason above."),
            access = "app", accessRow = "connector:google"),
    )
    val setUpTokenCard = Card("card_connect0011", "plugin-ok", computer = computerName, session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "b".repeat(64),
        fields = linkedMapOf("title" to SealedValue.Text("Set up GitHub?"), "reason" to SealedValue.Text("The steps are in Settings, Plugins, GitHub, on Studio."), "detail" to SealedValue.Text("Your repositories, issues and pull requests on GitHub, with a token of your own. You make a token on GitHub's page, which is filled in already, and paste it here. This is on Studio.")),
        options = listOf(CardOption("approve", CardOption.Kind.approve, "Set up"), CardOption("deny", CardOption.Kind.deny, "Not now")),
        say = CardSay("Set up GitHub?", mapOf("title" to "Request", "reason" to "Next", "detail" to "What it does"), said = setOf("computer", "title"), title = "Set up GitHub?", line = "Alpha wants to search your GitHub repository.", acts = listOf("reason"), words = "Alpha wrote the reason above."),
        access = "app", accessRow = "connector:github")
    /** The same of a bot on Laptop, seen from a phone that is with Studio. */
    val setUpThereCard = setUpTokenCard.let { it.copy(computer = "Laptop", fields = LinkedHashMap(it.fields + ("reason" to SealedValue.Text("The steps are in Settings, Plugins, GitHub, on Laptop.")))) }
    /** The fields of the connectors set up by hand. The keys are made up and never held: only whether one is kept. */
    fun setUpFields(token: Boolean) = listOf(
        SettingsEntry("plugin:moss/github.token", "plugin:moss/github", "Token", apps = listOf("moss", "moss-code"), kind = "secret", set = token, belongs = SettingBelongs.Person, change = SettingChange.yes),
        SettingsEntry("plugin:moss/slack.appId", "plugin:moss/slack", "App id", apps = listOf("moss", "moss-code"), kind = "text", value = SettingValue.Text("made-up-app"), belongs = SettingBelongs.Person, change = SettingChange.yes),
        SettingsEntry("plugin:moss/slack.appSecret", "plugin:moss/slack", "App secret", apps = listOf("moss", "moss-code"), kind = "secret", set = true, belongs = SettingBelongs.Person, change = SettingChange.yes),
        SettingsEntry("plugin:moss/meta.appId", "plugin:moss/meta", "App id", apps = listOf("moss", "moss-code"), kind = "text", value = SettingValue.Text(""), belongs = SettingBelongs.Person, change = SettingChange.yes))
    /** Made-up pictures for the two apps: a calendar's and a speech bubble's. */
    val CONNECT_ICONS = mapOf("connector:apple-calendar" to "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABUElEQVR42u3XwY3DIBAFULfgarjntKKEHFINRVDOlMNhC/ABiRBpvPJa8QSyGyXM/MO/JfL8h4Fk+v46TZYzAQAAXV9wNaGGalJNrilvTuZZiGdzrwDw/IAySIhn/heAOFDxfeJfAObBVl16G+ZnADSU3yJ0AURF5cXtcHTgFaXxLQCkGIAeATjF5dc4CSAYAAgSABkAIAkgGQBIEkA2AJAlgGIkAAAAABhgWZZtipH8dAYAAAAAAAD0ApzPl1/5lM8AAAAAwCEIAAAAAAC4BQAAAADgEAQAAAAAANwCAAAAADoBsoEDMEsAyQBAkgDIAABJAMEAQJAAnAEAJwE0bYOBbwHa970H4BWvvm8BuCUqLB/vdT0C0HYj0FFPCWBWgkDcpRtAw3aIj/q1AKwHIw226r6lWyvA9ndC4AekD/nvkHkW4tlcT6deAHUBgHWAK+E9ITvbNaqBAAAAAElFTkSuQmCC",
        "connector:imessage-history" to "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABLElEQVR42u3bwQ2DMAxAUVZgmtx7ZIaOwxAZx4cOwxBINIcgVZVIC60TJ/mWfESNX1sEiT3cHveh5xwAAODUBS7kHFJCLiHXkFvhXONaJK7NaQBM8QO2SlLimv8C4Csq/D39LwBjZd966tcwXgFoofhXhFMAvqHik3+Hoxve1mhO3wBIwwDyCcA1XPyeLgUwdwAwpwCkAwBJASwdACwpAJVn+6uh+O5wCGCi8AwQugBaYR4gV5gEyB2mAEqFCYDSURTASgBQAsBaAJATwGoAAAAAAAAAAM8BAPAuAAD7AewIsSfIrnCDAN2eC1RzMnS0eGNng7pHY5kKAMA8gPEeAV2ACpok8jZIGMuVFhmapGiTo1GSVlmapWmXZ2CCkRmGphibY3CS0VkAOgd4AhcKVs/8rnoAAAAAAElFTkSuQmCC")
    /** A made-up app's icon: a page with lines, 64 px. */
    /** OpenSky's logo as an environment answers it, from the plugin's own folder where the tests run in the repository; none in the installed stand-in app. */
    val openSkyLogo: String? by lazy { File("../../../plugins/moss/plugins/opensky/assets/icon.png").takeIf { it.isFile }?.let { java.util.Base64.getEncoder().encodeToString(it.readBytes()) } }
    const val APP_ICON_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAChklEQVR42u2bS27bMBCGcwMdRUfQtYouqiNo0zpteoqmtdOulPiV7nKIIIkjSqbfcrKZzgDKJqjBoUWLEsEBvqU5///BsJRAOjvz48ePH415fd2HSIykiETAMrLKQpnCUxaPqkXQcihjZLJ4gCQdKP4eyhzUKv/ysg+QOwQ6CmUPjixfYvkSDyih41CH4BgBiQPl30i0yu/3ZYSAY0Q6AlIHBaTM8rsQAUdR3yeU5S5GwFFijoDUYQEpR4B0WIBUCtjttuAyRgVMb//Ch4+frEIZrAmwXf4NowK22y1wOf/63Xp5yqCTmSFgA1yKIofp9BYGV3+sQLspg05mowK6iFLAZrMBl/EC1ALW4DJKAev1GrhM8EfI9lWAMuhkNiqgLfcB1gT0WnAfQBkMC1gBFyEyGE+m0B/8tgLtpgw6mZUCVqsVuIwX4AUoZrlcgssYFTAaTxr7taddrRPQ9CWvEQGLxRK49M4vmrve4y6dbIdgCFgAl9lsBqPRBH71r04K7aBdOtkOYVRAF1EKkHIBLuMFqAVIcBmlgPlcApfhcGz9r0HKoJPZqIC2/D/AmoAvDd4HHIIyGBVQFHPg8vj4BDf4Fbz8ObAC7aYMOpmNCugiXoBq8nwOLsMQUEgEHEVyBKTcA69vRrV/xemMBgWoH5ERoogR4GDqUsbdZ4CYIyDkHvi59612eTqjQQG8x+mFyFMEVNzfP0B6PYQfl/2joM/SGZxdBuA9KFkJiLIsB5egTlrPC+OHEocE6D0sXQkIkDsHylOH494ZyDKBEgQeIKCjUPZ6b408P4sASRDoGJS5Xvl3IiIk7UBxymjupan/iAiRuFokW1BYVlko0+lem/Pjx4+T8w92NWCPwmvNdwAAAABJRU5ErkJggg=="

    /**
     * A bot asks to start a coding agent (`approvals/bot-check.ts`), as an engine from before the cards had words sends it: what it
     * asks comes as code, and what "Always" would keep as a table.
     */
    val startAgentOldCard = Card("card_start0001", "tool", computer = "Beta", session = "s_alpha", bot = "alpha", origin = "user",
        issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "4".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("Start an agent"),
            "what" to SealedValue.Code("Start opencode: a coding agent outside MOSS's sandbox"),
            "detail" to SealedValue.Code(START_AGENT_TASK),
            "computer" to SealedValue.Code("Beta"),
            "rule" to SealedValue.Rows(listOf(SealedValue.Row("kind", "tool"), SealedValue.Row("target", "Start opencode"), SealedValue.Row("bot", "alpha"), SealedValue.Row("computers", "Beta"))),
        ),
        options = listOf(CardOption("approve", CardOption.Kind.approve, "Approve"), CardOption("always", CardOption.Kind.approve, "Always allow", true), CardOption("deny", CardOption.Kind.deny, "Not now")),
    )
    /** The same card from an engine that says it in words (`Card.say`). */
    val startAgentCard = startAgentOldCard.copy(id = "card_start0002", hash = "5".repeat(64),
        fields = startAgentOldCard.fields + mapOf("what" to SealedValue.Text("A coding agent works outside MOSS's sandbox."), "detail" to SealedValue.Code(START_AGENT_TASK, "text")),
        say = CardSay("Alpha wants to start OpenCode on Beta", mapOf("title" to "Request", "what" to "Good to know", "computer" to "Environment", "detail" to "What it is asked to do", "rule" to "What Always keeps"),
            "Always: Alpha may start OpenCode on Beta", setOf("computer", "rule", "title")))
    /** A start on a model with no plain name and with a saved key, as the engine words it (`engine-cards.json`). */
    val startAgentModelCard = startAgentCard.copy(id = "card_start0003", hash = "9".repeat(64),
        fields = startAgentCard.fields + mapOf("source" to SealedValue.Rows(listOf(SealedValue.Row("Agent", "moss-code"))), "command" to SealedValue.Code("acme/nova-ember-2"),
            "rule" to SealedValue.Rows(listOf(SealedValue.Row("kind", "tool"), SealedValue.Row("target", "Start moss-code"), SealedValue.Row("bot", "alpha"), SealedValue.Row("computers", "Beta")))),
        say = CardSay("Alpha wants to start a coding agent with nova-ember-2 of Acme, with a key of yours, on Beta",
            mapOf("title" to "Request", "what" to "Good to know", "computer" to "Environment", "detail" to "What it is asked to do", "source" to "From", "command" to "Model", "rule" to "What Always keeps"),
            "Always: Alpha may start moss-code on Beta", setOf("command", "computer", "rule", "title")))
    /** A card of things no build has heard of, as the client reads it from a newer engine: a kind, fields, shapes and an answer of its own. */
    val inventedCard = Card("card_newkind01", "moon-landing", computer = "Beta", session = "s_alpha", bot = "alpha", origin = "user",
        issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "6".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("Book the picnic?"),
            "spot" to SealedValue.Rows(listOf(SealedValue.Row("Name", "The meadow by the lake"), SealedValue.Row("Seats › Adults", "4"), SealedValue.Row("Seats › Children", "2"), SealedValue.Row("Type", "place"))),
            "menu" to SealedValue.ListOf(listOf("Tomato focaccia", "Lemon pasta salad", "Peaches")),
            "weather" to SealedValue.Rows(listOf(SealedValue.Row("High", "24.5"), SealedValue.Row("Rain", "No"), SealedValue.Row("Type", "forecast"))),
            "sketch" to SealedValue.Picture("image/png", "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAoCAIAAACO8WhuAAAAjUlEQVR42u3Xuw2DQBBF0VeiC7Eoi5gyHLoSh8SkjhAYs9rPkW4FJ5k3md8f7RQEgAAButj6enwHaE/nrFEG1DlllDF1jhsBAgQIECBXzA6ypP1iAgSoZqDnMt1dM0AFLOpRS3Mihb3SAcqtWOkM5e9Y6dvlulSG0vkhQIAAAQIECBAgQAIECBAgQK21AeILxWqEstfiAAAAAElFTkSuQmCC"),
        ),
        options = listOf(CardOption("book", CardOption.Kind.approve, "Book it"), CardOption("later", CardOption.Kind.other, "Ask me on Friday"), CardOption("no", CardOption.Kind.deny, "Not now")),
        say = CardSay("Alpha wants to book a picnic for Saturday", mapOf("title" to "Request", "spot" to "Where", "menu" to "What to bring", "weather" to "The forecast", "sketch" to "A sketch of the spot"), said = setOf("title")))
    /** A change another bot wanted, and a plugin's OK card it wanted, as the engine sends them (`engine-cards.json`). */
    private val wantedByLuna = "reason" to SealedValue.Rows(listOf(SealedValue.Row("Wanted by", "The bot Luna")))
    private val approveOrDeny = listOf(CardOption("approve", CardOption.Kind.approve, "Approve"), CardOption("deny", CardOption.Kind.deny, "Deny"))
    val wantedCards = listOf(
        Card("card_wanted0001", "change", session = "s_alpha", bot = "alpha", origin = "bot", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "7".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Change this setting?"),
                "detail" to SealedValue.Rows(listOf(SealedValue.Row("Environment", "Beta"), SealedValue.Row("Setting", "Appearance"), SealedValue.Row("Now", "Match the system"), SealedValue.Row("To", "Dark"))), wantedByLuna),
            options = approveOrDeny, say = CardSay("Change this setting?", mapOf("title" to "Request", "detail" to "Details", "reason" to "Why"), said = setOf("title"))),
        Card("card_wanted0002", "plugin-ok", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "8".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Turn on this plugin?"), "what" to SealedValue.ListOf(listOf("It adds a tool: Add a note.", "It reads and keeps its own data.")),
                "source" to SealedValue.Text("From the folder you picked"), wantedByLuna),
            options = approveOrDeny, say = CardSay("Turn on this plugin?", mapOf("title" to "Request", "what" to "What it asks", "source" to "From", "reason" to "Why"), said = setOf("title"))),
    )
    /** What a bot remembers, with the words. */
    val memory = listOf(
        com.waifucave.moss.phone.model.BotMemoryFile("about-you.md", ago(3_600)) to "Prefers short answers. Up at seven, no messages after ten in the evening.",
        com.waifucave.moss.phone.model.BotMemoryFile("people.md", ago(260_000)) to "Jo likes window seats. Kim is vegetarian. The book club meets every other Thursday.",
        com.waifucave.moss.phone.model.BotMemoryFile("release-checklist.md", ago(7_200)) to "Run the checks first. Write the notes before the build. Never on a Friday evening.",
    )
    /** Agents that bots started: the iPhone's own sample. */
    val botAgents: List<SessionRow> = listOf(
        SessionRow("a1", bot = "luna", computer = computerName, title = "Read the receipts into one table", status = SessionStatus.prompting, startedAt = ago(1800), updatedAt = ago(20), backend = "claude-code"),
        SessionRow("a2", bot = "luna", computer = computerName, title = "Check the totals against the bank", status = SessionStatus.idle, startedAt = ago(9000), updatedAt = ago(2400), backend = "codex"),
        SessionRow("a3", bot = "juniper", computer = computerName, title = "Watch the timetable for changes", status = SessionStatus.prompting, startedAt = ago(5000), updatedAt = ago(60), backend = "opencode"),
        SessionRow("a4", bot = "luna", computer = computerName, title = "Tidy the scans folder", status = SessionStatus.failed, startedAt = ago(30000), updatedAt = ago(18000), backend = "opencode"),
        SessionRow("a5", bot = "wren", computer = computerName, title = "Fix the broken links in the docs", status = SessionStatus.idle, startedAt = ago(40000), updatedAt = ago(26000), backend = "codex"),
        SessionRow("a6", bot = "luna", computer = computerName, title = "Rename the invoices by date", status = SessionStatus.idle, startedAt = ago(90000), updatedAt = ago(86000), backend = "claude-code"),
        SessionRow("a7", bot = "luna", computer = computerName, title = "Find last year's tax folder", status = SessionStatus.idle, startedAt = ago(190000), updatedAt = ago(180000), backend = "codex"),
    )
    /** Ember's chat: replies to older messages, a reaction of the bot's, a corrected message and one taken back. The iPhone's own sample. */
    val threadConversation: List<ChatMessage> = run {
        val all = mutableListOf(
            ChatMessage("ember-1", MessageRole.user, "Can you book us the train to the coast on Friday?", ago(5400)),
            ChatMessage("ember-2", MessageRole.bot, "Booked: the 9:40, coach 4, seats 31 and 32.", ago(5300)),
            ChatMessage("ember-3", MessageRole.bot, "Your dentist can also see you on Tuesday at 11.", ago(5200)),
            ChatMessage("ember-4", MessageRole.user, "Is one of the two by the window?", ago(5100)),
            ChatMessage("ember-5", MessageRole.bot, "Both are now: I changed them to seats 35 and 36.", ago(5000), edited = true),
            ChatMessage("ember-6", MessageRole.user, "Tuesday works, thanks!", ago(4900), reaction = "\uD83D\uDC4D"),
            ChatMessage("ember-7", MessageRole.bot, "", ago(4800), takenBack = true),
            ChatMessage("ember-8", MessageRole.bot, "It's in your calendar.", ago(4700)),
            ChatMessage("ember-9", MessageRole.bot, "The 9:40 leaves from platform 3, not 5.", ago(4600)),
        )
        for ((i, to, first) in listOf(Triple(3, 1, 1), Triple(4, 3, 1), Triple(5, 2, 2), Triple(8, 4, 1)))
            all[i] = all[i].answers(ReplyLink(all[to].id, all[first].id, ReplyLink.Said(all[to].role == MessageRole.user, all[to].text)))
        all
    }
    /** Cards as the engine words them now: a short question, one sentence, what it is done to in view, everything else behind Details. */
    val kindCards: Map<String, Card> = run {
        val labels = mapOf("title" to "Request", "what" to "Tool", "command" to "Command", "paths" to "Files", "computer" to "Environment", "reason" to "Why", "detail" to "Details", "source" to "From", "rule" to "What Always keeps")
        fun card(n: Int, kind: String, title: String, line: String, fields: Map<String, SealedValue>, options: List<CardOption>, acts: List<String>, always: String? = null, children: List<CardChild> = emptyList()) =
            Card("card_kind000$n", kind, computer = computerName, session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "$n".repeat(64),
                fields = linkedMapOf<String, SealedValue>("title" to SealedValue.Text(title)) + fields + ("computer" to SealedValue.Text(computerName)), options = options, children = children,
                say = CardSay(title, labels, always, setOf("title", "computer"), title, line, acts))
        fun two(yes: String = "Allow", no: String = "Deny") = listOf(CardOption("approve", CardOption.Kind.approve, yes), CardOption("deny", CardOption.Kind.deny, no))
        val three = listOf(CardOption("approve", CardOption.Kind.approve, "Allow"), CardOption("always", CardOption.Kind.approve, "Always allow", true), CardOption("deny", CardOption.Kind.deny, "Deny"))
        linkedMapOf(
            "command" to card(1, "tool", "Run a command?", "Alpha wants to delete the old build folder.",
                mapOf("command" to SealedValue.Code("rm -rf build", "sh"), "reason" to SealedValue.Text("The bot didn't wait for this: if you allow it, it runs once, by itself, in the background, and the bot gets what it printed."),
                    "detail" to SealedValue.Rows(listOf(SealedValue.Row("Working folder", "/home/ada/site")))), three, listOf("command"), "Always: Alpha may run exactly this command on Studio, in any folder"),
            "file" to card(2, "tool", "Change a file?", "Alpha wants to write your packing list.",
                mapOf("paths" to SealedValue.Code("/home/ada/Documents/packing.txt"), "reason" to SealedValue.Text("This file is outside the folders its tools may write to.")),
                listOf(CardOption("once", CardOption.Kind.approve, "Just this file"), CardOption("folder", CardOption.Kind.approve, "Any file in Documents"), CardOption("deny", CardOption.Kind.deny, "Deny")), listOf("paths")),
            "mail" to card(3, "tool", "Send an email?", "Ember wants to send the answer to your dentist.", mapOf("detail" to SealedValue.Rows(listOf(SealedValue.Row("To", "The practice"), SealedValue.Row("Subject", "Tuesday at 11")))), two("Send", "Don't send"), emptyList()),
            "delete" to card(4, "change", "Delete a bot?", "Alpha wants to delete Fern for good. It can't be undone.", mapOf("detail" to SealedValue.Rows(listOf(SealedValue.Row("Bot", "Fern")))), two("Delete", "Keep"), emptyList()),
            "plugin" to card(5, "plugin-ok", "Turn on a plugin?", "Alpha wants to turn on Office, which works with documents.", mapOf("source" to SealedValue.Text("From the plugins of MOSS")), two("Turn on", "Don't"), emptyList(),
                children = listOf(CardChild("office", "Office", true), CardChild("office-sheets", "Office: spreadsheets", true), CardChild("office-mail", "Office: sends mail", false))),
            "proxy" to card(7, "change", "Change the browser's proxy?", "Alpha wants to change the proxy of the built-in browser.", mapOf("detail" to SealedValue.Rows(listOf(SealedValue.Row("Environment", computerName),
                SealedValue.Row("Setting", "Your proxy's address"), SealedValue.Row("Now", "None"), SealedValue.Row("To", "http://192.168.1.5:3128")))), two("Change", "Don't"), listOf("detail")),
            "app" to accessCards[0].copy(id = "card_kind0006", say = accessCards[0].say!!.copy(title = "Use Notebook?", line = "Alpha wants to use this app on Studio.", acts = emptyList())),
        )
    }
    /** A connector an agent proposed from its session: the card as the engine makes it (`Suggest`). */
    val proposalCards = listOf(
        Card("card_proposal001", "plugin-ok", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "9".repeat(64),
            fields = linkedMapOf("title" to SealedValue.Text("Tracker"), "what" to SealedValue.ListOf(listOf("mcp-tracker-example is data only: files, no code.", "It adds: mcpServers.", "Its components reach only mcp.tracker.example.", "MOSS made this plugin around an MCP server's address; you can open and edit it in the plugins folder.")),
                "source" to SealedValue.Text("You added it in the app."), "reason" to SealedValue.Rows(listOf(SealedValue.Row("Wanted by", "Fix the login")))),
            options = approveOrDeny, say = CardSay("Tracker", mapOf("title" to "Request", "what" to "What it asks", "source" to "From", "reason" to "Why"), said = setOf("title"))),
    )
    /** Another bot's look and instructions changed in one call, as the engine sends it (`engine-cards.json`). */
    val editBotCard = Card("card_editbot001", "confirm", session = "s_alpha", bot = "alpha", origin = "user", issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "a".repeat(64),
        fields = linkedMapOf("title" to SealedValue.Text("Change another bot?"),
            "what" to SealedValue.Text("A bot of yours wants to change another bot as listed, and to replace its instructions with the text below. A yes does all of it."),
            "source" to SealedValue.Code("alpha"),
            "detail" to SealedValue.Rows(listOf(SealedValue.Row("Bot", "Luna (luna)"), SealedValue.Row("Name", "Luna → Moon"), SealedValue.Row("Shape", "drop → dome"), SealedValue.Row("Colour", "coral → violet"))),
            "command" to SealedValue.Code("You are Moon, Ada's night owl.\n\nYou answer briefly and you like tea.", "markdown")),
        options = approveOrDeny, say = CardSay("Change another bot?", mapOf("title" to "Request", "what" to "What it asks", "source" to "Asked by", "detail" to "What changes", "command" to "The new instructions"), said = setOf("title")))
    const val START_AGENT_TASK = "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are."

    /** A plugin's OK card with a checkbox per child plugin; one label holds a line break (drawn as ⏎). */
    val pluginOkCard = Card("card_6c5d4e3f", "plugin-ok", computer = computerName, origin = "user",
        issuedAt = ago(15), expiresAt = Long.MAX_VALUE, hash = "e".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("Turn on Office?"),
            "what" to SealedValue.Text("Office adds documents, sheets and slides. It comes with these parts."),
            "source" to SealedValue.Code("office 2.1.0"),
        ),
        options = listOf(CardOption("deny", CardOption.Kind.deny, "Not now"), CardOption("approve", CardOption.Kind.approve, "Turn on")),
        children = listOf(
            CardChild("office-docs", "Documents", true),
            CardChild("office-sheets", "Sheets", true),
            CardChild("office-mail", "Mail\nSend email as you", false),
        ),
    )

    /** A card whose values overflow their area: a 6-line command and detail, 8 paths, the site, and the rule last. */
    val tallCard = Card("card_7d6e5f4a", "tool", computer = computerName, bot = "luna", origin = "user",
        issuedAt = ago(20), expiresAt = Long.MAX_VALUE, hash = "d".repeat(64),
        fields = linkedMapOf(
            "title" to SealedValue.Text("Run a cleanup script?"),
            "what" to SealedValue.Text("Luna wants to tidy the build folders."),
            "command" to SealedValue.Code((1..6).joinToString("\n") { "rm -rf packages/app$it/dist" }, "sh"),
            "detail" to SealedValue.Code((1..6).joinToString("\n") { "step $it of 6" }),
            "paths" to SealedValue.ListOf((1..8).map { "packages/app$it/dist/" }),
            "host" to SealedValue.Code("registry.example.com"),
            "rule" to SealedValue.Rows(listOf(SealedValue.Row("What", "this exact command"), SealedValue.Row("Where", "any folder, on Studio only"))),
        ),
        options = listOf(
            CardOption("deny", CardOption.Kind.deny, "Deny"),
            CardOption("allow_always", CardOption.Kind.approve, "Always allow", rememberAlways = true),
            CardOption("allow_once", CardOption.Kind.approve, "Allow"),
        ),
    )

    val cards: List<Card> = listOf(
        Card("card_0a1b2c3d", "tool", computer = computerName, session = "s_alpha", bot = "alpha", origin = "routine",
            issuedAt = ago(150), expiresAt = now + 450_000, hash = "a".repeat(64),
            fields = linkedMapOf(
                "title" to SealedValue.Text("Run a command?"),
                "what" to SealedValue.Text("Alpha wants to clear the old build folder."),
                "command" to SealedValue.Code("rm -rf build/", "sh"),
                "computer" to SealedValue.Text(computerName),
                "risk" to SealedValue.Text("Deletes a folder"),
            ),
            options = listOf(
                CardOption("allow_once", CardOption.Kind.approve, "Allow"),
                CardOption("allow_always", CardOption.Kind.approve, "Always allow", rememberAlways = true),
                CardOption("deny", CardOption.Kind.deny, "Deny"),
            )),
        Card("card_9f8e7d6c", "agent-permission", computer = computerName, session = "c2", origin = "agent",
            issuedAt = ago(600), expiresAt = now + 900_000, hash = "b".repeat(64),
            fields = linkedMapOf(
                "title" to SealedValue.Text("Delete a folder?"),
                "what" to SealedValue.Text("MOSS Code wants to remove the old form folder."),
                "paths" to SealedValue.ListOf(listOf("src/settings/old-form/", "src/settings/old-form.test.ts")),
                "computer" to SealedValue.Text(computerName),
                "reason" to SealedValue.Text("The settings page no longer uses it."),
            ),
            options = listOf(
                CardOption("allow_once", CardOption.Kind.approve, "Allow"),
                CardOption("deny", CardOption.Kind.deny, "Deny"),
            )),
        Card("card_55aa66bb", "tool", computer = computerName, session = "s_pip", bot = "pip", origin = "bot",
            issuedAt = ago(90), expiresAt = now + 800_000, hash = "c".repeat(64),
            fields = linkedMapOf(
                "title" to SealedValue.Text("Send an email?"),
                "what" to SealedValue.Text("Pip wants to send the moved invitation."),
                "detail" to SealedValue.Rows(listOf(SealedValue.Row("To", "the book club"), SealedValue.Row("Subject", "Thursday instead"))),
                "computer" to SealedValue.Text(computerName),
            ),
            options = listOf(
                CardOption("allow_once", CardOption.Kind.approve, "Send"),
                CardOption("deny", CardOption.Kind.deny, "Don't send"),
            )),
    )

    val backends: List<AgentBackend> = listOf(
        AgentBackend("moss-code", "MOSS Code", true, BranchesFrom.answer, true), AgentBackend("claude-code", "Claude Code", true, BranchesFrom.answer, true),
        AgentBackend("codex", "Codex", true, BranchesFrom.answer, true), AgentBackend("gemini", "Gemini", true), AgentBackend("opencode", "OpenCode", true, BranchesFrom.end, true),
    )

    /** A model with six efforts, the last "persistent": what the slider's six stops show. */
    val astra = ModelOption("astra-6-3", "6.3 Astra", listOf("none", "low", "medium", "high", "xhigh", "persistent"), "high")

    fun options(backend: String): BackendOptions = when (backend) {
        "claude-code" -> BackendOptions(backend, models = listOf(
            ModelOption("claude-opus", "Opus", listOf("low", "medium", "high"), "high"),
            ModelOption("claude-sonnet", "Sonnet", listOf("low", "medium", "high"), "medium"),
        ), defaultModel = "claude-opus", defaultEffort = "high")
        "codex" -> BackendOptions(backend, models = listOf(ModelOption("gpt-5-codex", "GPT-5 Codex", listOf("low", "medium", "high"), "medium")),
            defaultModel = "gpt-5-codex", defaultEffort = "medium")
        "moss-code" -> BackendOptions(backend, models = listOf(ModelOption("kimi-k3", "Kimi K3", listOf("medium", "high"), "medium"),
            ModelOption("gpt-5", "GPT-5", listOf("low", "medium", "high"), "medium"),
            // A faster mode is its own row with `variantOf`; one whose base isn't listed shows as a row of its own.
            ModelOption("gpt-5-fast", "GPT-5 Fast", listOf("low", "medium", "high"), "medium", ModelVariant("gpt-5", "fast")),
            ModelOption("kimi-k3-turbo", "Kimi K3 Turbo", listOf("medium"), "medium", ModelVariant("kimi-k3-base", "turbo"))), defaultModel = "kimi-k3", defaultEffort = "medium")
        // An agent whose models are unknown until it starts.
        else -> BackendOptions(backend, known = false, models = emptyList())
    }

    val recentStart = RecentStart(
        last = RecentStart.Choice("claude-code", "claude-sonnet", "medium"),
        byBackend = listOf(RecentStart.Choice("claude-code", "claude-sonnet", "medium"), RecentStart.Choice("codex", "gpt-5-codex", "high")),
        roots = listOf("home/Studio/moss", "home/Studio/website", "home/Studio/tools"),
    )

    // A tab Alpha has open, and the stream the fake watch brings

    val alphaTab = ViewableTab("tab_alpha_1", computerName, ViewableTab.Owner.Bot("alpha"), "Quarterly report", "https://example.com/reports/q3", 640, 400)

    /** A plain picture of the given grey, as a JPEG: what a headless tab's stream is made of. Needs the platform's graphics (a device or Robolectric). */
    fun tabJPEG(shade: Int, label: String = ""): ByteArray {
        val bitmap = Bitmap.createBitmap(320, 200, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.rgb(shade, shade, shade))
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 24f }
        canvas.drawText(label, 16f, 40f, paint)
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 80, out)
        return out.toByteArray()
    }

    /** A JPEG stream: its config, then three pictures, each a keyframe. */
    fun tabPieces(): List<TabPiece> = listOf(
        TabPiece.Config(TabVideoCodec.jpeg, 640, 400, "jpeg"),
        TabPiece.Frame(true, 1_000, tabJPEG(242, "Quarterly report")),
        TabPiece.Frame(true, 2_000, tabJPEG(217, "Quarterly report")),
        TabPiece.Frame(true, 3_000, tabJPEG(191, "Quarterly report")),
    )

    // The one settings list (`settings.list`, `settings.choices`, `settings.set`)

    val settingsChoicesByList: Map<String, List<SettingChoice>> = mapOf(
        "models" to listOf(
            SettingChoice(SettingValue.Text("fireworks/kimi-k3"), "Kimi K3"),
            SettingChoice(SettingValue.Text("anthropic/claude-sonnet-4-6-extended"), "Anthropic Claude Sonnet 4.6 Extended Context"),
            SettingChoice(SettingValue.Text("openai/gpt-5"), "GPT-5"),
        ),
    )

    /** Claude on Google Cloud's two settings (Belgium chosen, which runs only the older models), and the environment's models for that place. */
    val claudeOnGoogleFields = listOf(
        SettingsEntry("plugin:moss/model-vertex-anthropic.projectId", "plugin:moss/model-vertex-anthropic", "Project ID", help = "Leave it empty to use the project your key belongs to.", apps = listOf("moss", "moss-code"), kind = "text", value = SettingValue.Text(""), belongs = SettingBelongs.Person, change = SettingChange.yes),
        SettingsEntry("plugin:moss/model-vertex-anthropic.claudeLocation", "plugin:moss/model-vertex-anthropic", "Where Claude runs",
            help = "Every choice except Anywhere costs 10% more. Ohio, Belgium and Singapore run only Opus 4.6, Sonnet 4.6 and Haiku 4.5 (Singapore without Haiku 4.5).", apps = listOf("moss", "moss-code"), kind = "choice",
            choices = listOf(SettingChoice(SettingValue.Text("global"), "Anywhere (cheapest)"), SettingChoice(SettingValue.Text("us"), "Only in the US"), SettingChoice(SettingValue.Text("eu"), "Only in Europe"), SettingChoice(SettingValue.Text("us-east5"), "Only in Ohio (older models)"), SettingChoice(SettingValue.Text("europe-west1"), "Only in Belgium (older models)"), SettingChoice(SettingValue.Text("asia-southeast1"), "Only in Singapore (older models)")),
            value = SettingValue.Text("europe-west1"), belongs = SettingBelongs.Person, change = SettingChange.yes))
    val claudeOnGoogleModels = listOf(
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-opus-4-6"), "Claude Opus 4.6 · Claude on Google Cloud", detail = "\$5.50 in · \$27.50 out / 1M tokens"),
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-sonnet-4-6"), "Claude Sonnet 4.6 · Claude on Google Cloud", detail = "\$3.30 in · \$16.50 out / 1M tokens"),
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-haiku-4-5@20251001"), "Claude Haiku 4.5 · Claude on Google Cloud", detail = "\$1.10 in · \$5.50 out / 1M tokens"),
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-opus-5-6"), "Claude Opus 5.6 · Claude on Google Cloud", off = "Claude Opus 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-sonnet-5-6"), "Claude Sonnet 5.6 · Claude on Google Cloud", off = "Claude Sonnet 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
        SettingChoice(SettingValue.Text("vertex-anthropic/claude-haiku-5-5"), "Claude Haiku 5.5 · Claude on Google Cloud", off = "Claude Haiku 5.5 isn't available with “Only in Belgium (older models)”. Change where Claude runs."),
    )

    val settingsEnvironments: List<SettingsComputerList> = listOf(
        SettingsComputerList(
            computer = computerName,
            device = "dev_studio",
            isSelf = true,
            online = true,
            asOf = ago(10),
            entries = listOf(
                SettingsEntry(
                    id = "computer.level",
                    section = "levels",
                    title = "Approval level",
                    help = "Controls when MOSS asks for your approval before running commands or editing files.",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(
                        SettingChoice(SettingValue.Text("ask-risky"), "Ask if risky"),
                        SettingChoice(SettingValue.Text("automatic"), "Fully automatic", confirm = true),
                    ),
                    value = SettingValue.Text("automatic"),
                    change = SettingChange.confirm,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "coding.startLevel", section = "levels", title = "New coding sessions start at",
                    help = "Applies to new coding sessions on this environment. Existing sessions keep their own level.",
                    apps = listOf("moss-code"), kind = "choice",
                    choices = listOf(
                        SettingChoice(SettingValue.Text("read-only"), "Read only"),
                        SettingChoice(SettingValue.Text("ask"), "Ask before every action"),
                        SettingChoice(SettingValue.Text("ask-risky"), "Ask before risky actions"),
                        SettingChoice(SettingValue.Text("accept-edits"), "Ask before risky actions, edits allowed", confirm = true),
                        SettingChoice(SettingValue.Text("automatic"), "Fully automatic", confirm = true),
                    ),
                    value = SettingValue.Text("ask-risky"), change = SettingChange.confirm, asOf = ago(10),
                ),
                SettingsEntry(
                    id = "model.default",
                    section = "keys",
                    title = "Default model",
                    help = "The model used for new bots and coding sessions unless you pick another.",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choicesFrom = "models",
                    value = SettingValue.Text("anthropic/claude-sonnet-4-6-extended"),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "keys.anthropic",
                    section = "keys",
                    title = "Anthropic key",
                    help = "Stored encrypted on this environment. Never kept on your phone.",
                    apps = listOf("moss", "moss-code"),
                    kind = "secret",
                    value = null,
                    set = true,
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "keys.openai",
                    section = "keys",
                    title = "OpenAI key",
                    apps = listOf("moss", "moss-code"),
                    kind = "secret",
                    value = null,
                    set = false,
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "devices.relay",
                    section = "devices",
                    title = "Relay",
                    help = "Relay used when your phone and environment are on different networks.",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(
                        SettingChoice(SettingValue.Text("n0"), "n0's public relays across every region"),
                        SettingChoice(SettingValue.Text("direct"), "Direct only"),
                    ),
                    value = SettingValue.Text("n0"),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "links.relayAddress",
                    section = "devices",
                    title = "Relay server's address",
                    help = "Like https://relay.example.com. Saving an address uses it. Empty: n0's public relays.",
                    apps = listOf("moss", "moss-code"),
                    kind = "text",
                    value = SettingValue.Text(""),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "ui.appearance",
                    section = "appearance",
                    title = "Light or dark",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(SettingChoice(SettingValue.Text("light"), "Light"), SettingChoice(SettingValue.Text("dark"), "Dark"), SettingChoice(SettingValue.Text("system"), "System")),
                    value = SettingValue.Text("system"),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "notifications.enabled",
                    section = "notifications",
                    title = "Desktop alerts",
                    help = "Show alerts on this environment when a bot finishes.",
                    apps = listOf("moss"),
                    kind = "toggle",
                    value = SettingValue.Bool(true),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "tools.maxConcurrent",
                    section = "tools",
                    title = "Max agents",
                    help = "How many coding agents may run at once on this environment.",
                    apps = listOf("moss-code"),
                    kind = "number",
                    min = 1.0,
                    max = 16.0,
                    value = SettingValue.Number(4.0),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "account.label",
                    section = "account",
                    title = "Environment note",
                    apps = listOf("moss", "moss-code"),
                    kind = "text",
                    value = SettingValue.Text("Main desk"),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "tools.computerUse",
                    section = "tools",
                    title = "Computer use",
                    apps = listOf("moss", "moss-code"),
                    kind = "toggle",
                    value = SettingValue.Bool(false),
                    hereLine = "Change this on Studio.",
                    change = SettingChange.here,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "account.version",
                    section = "account",
                    title = "Engine",
                    apps = listOf("moss", "moss-code"),
                    kind = "state",
                    value = SettingValue.Text("0.9.4"),
                    change = SettingChange.no,
                    asOf = ago(10),
                ),
                SettingsEntry(
                    id = "future.gauge",
                    section = "account",
                    title = "Future control",
                    apps = listOf("moss", "moss-code"),
                    kind = "gauge",
                    value = SettingValue.Number(50.0),
                    change = SettingChange.yes,
                    asOf = ago(10),
                ),
            ),
        ),
        SettingsComputerList(
            computer = "Laptop",
            device = "dev_laptop",
            isSelf = false,
            online = false,
            asOf = ago(7200),
            entries = listOf(
                SettingsEntry(
                    id = "computer.level",
                    section = "levels",
                    title = "Approval level",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(
                        SettingChoice(SettingValue.Text("ask-risky"), "Ask if risky"),
                        SettingChoice(SettingValue.Text("automatic"), "Fully automatic", confirm = true),
                    ),
                    value = SettingValue.Text("ask-risky"),
                    change = SettingChange.confirm,
                    asOf = ago(7200),
                ),
            ),
        ),
    )

    // Second host (scenario multiHost): completely distinct bots, sessions, notices, and settings.
    const val secondHostId = "host_workstation"
    const val secondHostName = "Workstation"

    val secondHostBots: List<Bot> = listOf(
        Bot("cedar", "Cedar", model = "openai/gpt-5", face = BotFaceSpec(color = "sage"), state = BotState.idle, computer = secondHostName, mainSession = "s_cedar"),
        Bot("rowan", "Rowan", model = "anthropic/claude-sonnet", face = BotFaceSpec(color = "amber"), state = BotState.idle, computer = secondHostName, mainSession = "s_rowan"),
    )

    val secondHostSummaries: List<BotSummary> = listOf(
        BotSummary("cedar", last("Nightly build passed on Workstation.", BotSummary.From.bot, ago(180)), unread = true),
        BotSummary("rowan", last("Benchmarks are ready.", BotSummary.From.bot, ago(4200)), unread = false),
    )

    val secondHostSessions: List<SessionRow> = listOf(
        SessionRow("w1", computer = secondHostName, title = "Optimize shader pipeline", status = SessionStatus.prompting, startedAt = ago(900), updatedAt = ago(15),
            backend = "codex", model = "gpt-5-codex", root = "home/Workstation/render", branch = "perf", changes = 6),
    )

    val secondHostSettingsEnvironments: List<SettingsComputerList> = listOf(
        SettingsComputerList(
            computer = secondHostName,
            device = "dev_workstation",
            isSelf = true,
            online = true,
            asOf = ago(5),
            entries = listOf(
                SettingsEntry(
                    id = "computer.level",
                    section = "levels",
                    title = "Approval level",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(
                        SettingChoice(SettingValue.Text("ask-risky"), "Ask if risky"),
                        SettingChoice(SettingValue.Text("automatic"), "Fully automatic", confirm = true),
                    ),
                    value = SettingValue.Text("ask-risky"),
                    change = SettingChange.confirm,
                    asOf = ago(5),
                ),
                SettingsEntry(
                    id = "account.version",
                    section = "account",
                    title = "Engine",
                    apps = listOf("moss", "moss-code"),
                    kind = "state",
                    value = SettingValue.Text("0.9.5"),
                    change = SettingChange.no,
                    asOf = ago(5),
                ),
            ),
        ),
    )
}
