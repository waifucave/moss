#if DEBUG
import UIKit

enum BasicReplySamples {
    static let ticket = "**The 9:40 train** leaves from platform 3.\nCoach 4, seats 31 and 32."

    static func messages(_ page: String) -> [ChatMessage]? {
        let prompt: String, data: String
        var files: [ChatReplyFile] = []
        func part(_ json: String) -> String { "```moss-bot\n\(json)\n```" }
        func said(_ prompt: String, _ pieces: [String]) -> [ChatMessage] {
            [ChatMessage(id: "basic-request", role: .user, text: prompt, at: SampleData.ago(100)),
             ChatMessage(id: "basic-reply", role: .bot, text: pieces.joined(separator: "\n\n"), at: SampleData.ago(80))]
        }
        if page.hasPrefix("basic-table-") || page.hasPrefix("basic-sessions-") || page.hasPrefix("basic-code-") {
            return tables(String(page.dropFirst("basic-".count)), said)
        }
        if page.hasPrefix("basic-row-") { return row(String(page.dropFirst("basic-row-".count))) }
        switch page {
        case "basic-reply-read":
            // Only the fake's ticket goes through a reader that fails. The next answer uses the normal reader.
            _ = Markdown.cachedBlocks(ticket) { _ in throw CocoaError(.fileReadCorruptFile) }
            return said("Where do we board?", [ticket]) + [
                ChatMessage(id: "ticket-question", role: .user, text: "Are the seats together?", at: SampleData.ago(60)),
                ChatMessage(id: "ticket-answer", role: .bot, text: "Yes, they’re **side by side**.", at: SampleData.ago(40))]
        // A message with words and components in it: its bubbles, and the components between them.
        case "basic-words-choices":
            return said("Are you a good cook", [
                "Ha, I'm named Cook, but I don't have hands or a stove, so I can't claim any kitchen skills of my own. I can help with the thinking side of it, though: recipes, meal plans, substitutions, scaling quantities, timing a big dinner, or working out what to make from what's in your fridge.",
                "What are you in the mood for?",
                part(#"{"type":"choices","items":["Dinner idea","Use my leftovers","Meal plan","Baking help"]}"#)])
        // A bot's choice: two options; five, one of them long; the one the person took; one under the finger.
        case "basic-options-two", "basic-options-held":
            return said("Start OpenCode on ember for me", [
                "Should I start it on OpenCode's default model, or do you know the exact model ID for ember?",
                part(#"{"type":"choices","items":["Start with the default model","I'll give the exact model ID"]}"#)])
        case "basic-options-five", "basic-options-taken":
            let asked = said("What should we cook on Friday?", [
                "What are you in the mood for?",
                part(#"{"type":"choices","items":["Something quick","Vegetable curry with rice, and enough left over for lunch on Saturday","Soup","Pizza from the oven","Surprise me"]}"#)])
            return page == "basic-options-five" ? asked : asked + [
                ChatMessage(id: "basic-took", role: .user, text: "Pizza from the oven", at: SampleData.ago(60)),
                ChatMessage(id: "basic-after", role: .bot, text: "Good. I'll put flour and mozzarella on the list.", at: SampleData.ago(40))]
        // An answer of three paragraphs, one with a list and one with a table: each paragraph in its own bubble.
        case "basic-words-paragraphs":
            return said("What can I cook with eggs and rice?", [
                "Egg fried rice. It takes ten minutes and one pan, and cold rice from yesterday works even better than fresh.",
                "Beat two eggs, scramble them quickly in a hot pan and take them out. Fry the rice with a little oil until it starts to jump, then add the eggs back with soy sauce and a spring onion.",
                "Want me to turn it into a shopping list?"])
        // A report of four short paragraphs, one with line breaks and one with a list; another message right after it; a reply to the report, a
        // reaction on its second bubble. The desktop's and Android's own pictures show the same.
        case "basic-words-report":
            let report = "Your site runs at the new place now. Two things didn't come along.\n\nThey are still at the old host:\nthe guestbook\nthe mailing list\n\nTo bring them over I need:\n\n- your password there\n- a yes to 12 euros a month\n\nCan you sign in there today?"
            var all = [ChatMessage(id: "report-1", role: .user, text: "How is the move of the club's website going?", at: SampleData.ago(400)),
                       ChatMessage(id: "report-2", role: .bot, text: report, at: SampleData.ago(320)),
                       ChatMessage(id: "report-3", role: .bot, text: "The old site stays up until Friday, so nobody notices anything.", at: SampleData.ago(300)),
                       ChatMessage(id: "report-4", role: .user, text: "Yes, tonight after eight.", at: SampleData.ago(200)),
                       ChatMessage(id: "report-5", role: .bot, text: "Good. I'll remind you at eight.", at: SampleData.ago(100))]
            all[1].reactions = ["1": "👍"]
            all[3].answers(ReplyLink(id: "report-2", thread: "report-2", said: .init(mine: false, text: report), on: .init(piece: "3", words: "Can you sign in there today?")))
            all[4].answers(ReplyLink(id: "report-4", thread: "report-2", said: .init(mine: true, text: all[3].text)))
            return all
        case "basic-words-list":
            return said("What do I need for it?", [
                "Not much, and you may have most of it at home.",
                "For two people:\n\n- 300 g cooked rice\n- 3 eggs\n- 2 spring onions\n- Soy sauce",
                "Shall I add the onions to your list?"])
        // Formulas among the words, on lines of their own and in a list; wider than the page, in a table, and one that can't be drawn.
        case "basic-formulas", "basic-formulas-wide", "basic-formulas-wide-moved": return formulas(wide: page.contains("-wide"), said)
        case "basic-formulas-grid", "basic-formulas-gridwide", "basic-formulas-gridwriting", "basic-formulas-gridhead":
            return [formulaTable(page)]
        case "basic-words-table":
            return said("Which train should I take on Friday?", [
                "There are three good ones.",
                "All of them are direct:\n\n| Leaves | Arrives | Price |\n|---|---|---|\n| 8:05 | 11:10 | €24 |\n| 9:35 | 12:40 | €31 |\n| 12:05 | 15:10 | €19 |",
                "I'd take the one at 9:35: you arrive before lunch."])
        case "basic-words-all":
            return said("Can you show all the moss-bot stuff you have", [
                "Here are the four forms I can use. I've shown the two I can demo right now.",
                "**1. Links.** Tap to open a real public web page.",
                part(#"{"type":"links","items":[{"title":"Serious Eats","caption":"Recipes and kitchen science","url":"https://www.seriouseats.com/"},{"title":"BBC Good Food","caption":"Everyday recipes","url":"https://www.bbcgoodfood.com/"}]}"#),
                "**2. Map.** Pins for places I know.",
                part(#"{"type":"map","items":[{"title":"Mercato Centrale","caption":"Florence","lat":43.7765,"lon":11.2532},{"title":"Borough Market","caption":"London","lat":51.5055,"lon":-0.091}]}"#),
                "Photos and a coding session are the other two: I need a picture or a session to show them."])
        // The person's answers to a bot's questions: several in one bubble, one alone, one skipped.
        case "basic-answers":
            func answer(_ id: String, _ answers: [QuestionAnswer], _ ago: Int64) -> ChatMessage {
                var m = ChatMessage(id: id, role: .user, text: QuestionAnswer.words(answers), at: SampleData.ago(ago), answersQuestion: id)
                m.answers = answers; m.answersQuestionText = answers[0].question
                return m
            }
            return [ChatMessage(id: "basic-request", role: .user, text: "Start an agent for me", at: SampleData.ago(120)),
                    answer("q1", [.init(question: "Which folder should I use?", answer: "Delta"), .init(question: "What should the agent do once it is running?", answer: "Anything")], 110),
                    ChatMessage(id: "basic-reply", role: .bot, text: "Which model should it run on?", at: SampleData.ago(100)),
                    answer("q2", [.init(question: "Which model?", answer: "The usual one")], 90),
                    answer("q3", [.init(question: "Should I tell you when it is done?", answer: "Skipped")], 80)]
        case "basic-choices":
            prompt = "When could we meet tomorrow?"
            data = #"{"type":"choices","items":["Before lunch","After 3 pm","Friday instead"]}"#
        case "basic-choices-long":
            prompt = "What should we cook on Friday?"
            data = #"{"type":"choices","items":["Something quick","Vegetable curry with rice, and enough left for lunch","Surprise me"]}"#
        case "basic-links":
            prompt = "Where can I read about the train and metro?"
            data = #"{"type":"links","items":[{"title":"National rail","caption":"Routes and tickets","url":"https://www.cp.pt/"},{"title":"Lisbon Metro","caption":"Lines and service updates","url":"https://www.metrolisboa.pt/"}]}"#
        case "basic-session":
            prompt = "Open the session for the settings changes."
            data = #"{"type":"session","id":"c2","title":"Move the settings page"}"#
        case "basic-photos":
            prompt = "Which places have a view of the water?"
            data = #"{"type":"photos","items":[{"file":1,"title":"Harbour house","caption":"Two rooms, right at the water"},{"file":2,"title":"Lighthouse room","caption":"One bed, high up"},{"file":3,"title":"Dune cabin"}]}"#
            // One of them stands upright: each keeps its shape.
            files = [("Harbour house.jpg", 0.54, false), ("Lighthouse room.jpg", 0.62, true), ("Dune cabin.jpg", 0.08, false)].enumerated().map { i, p in
                ChatReplyFile(n: i + 1, name: p.0, picture: true, state: "ok", preview: SampleData.picture(p.1, night: p.2, tall: p.2))
            }
        case "basic-map":
            prompt = "Show me a few stops for a walk in Lisbon."
            data = #"{"type":"map","items":[{"title":"Rossio","caption":"Start at the fountain","lat":38.7139,"lon":-9.1394},{"title":"Santa Catarina","caption":"Stop at the viewpoint","lat":38.7093,"lon":-9.1474},{"title":"Praça do Comércio","caption":"Finish by the river","lat":38.7075,"lon":-9.1365}]}"#
        default: return nil
        }
        return [ChatMessage(id: "basic-request", role: .user, text: prompt, at: SampleData.ago(100)),
                ChatMessage(id: "basic-reply", role: .bot, text: "```moss-bot\n\(data)\n```", at: SampleData.ago(80), files: files)]
    }

    /// Pictures a bot sent as the files of its message: five frames of a film with nothing written for them; two; one; of very different shapes, some with
    /// words, one that isn't to be had and a document beside them; more than one event holds; and named by a block, as an older message has them.
    private static func row(_ kind: String) -> [ChatMessage]? {
        func frame(_ n: Int, _ name: String? = nil, _ shape: CGSize = CGSize(width: 480, height: 270), title: String? = nil, caption: String? = nil) -> ChatReplyFile {
            ChatReplyFile(n: n, name: name ?? "Frame \(n).jpg", picture: true, state: "ok", preview: SampleData.picture(CGFloat(n * 17 % 100) / 100, night: n % 3 == 0, shape: shape), title: title, caption: caption)
        }
        func sent(_ prompt: String, _ words: String, _ events: [[ChatReplyFile]]) -> [ChatMessage] {
            var text = ChatMessage(id: "s_alpha#2", role: .bot, text: words, at: SampleData.ago(80))
            text.message = "m2-aaaaa"
            return [ChatMessage(id: "s_alpha#1", role: .user, text: prompt, at: SampleData.ago(100)), text] + events.enumerated().map { i, files in
                var m = ChatMessage(id: "s_alpha#\(3 + i)", role: .bot, text: "", at: SampleData.ago(80), files: files)
                m.message = text.message; m.withMessage = true
                return m
            }
        }
        let film = "Which moments of the film are worth keeping?"
        switch kind {
        case "one": return sent(film, "This one, right at the start.", [[frame(1)]])
        case "two": return sent(film, "These two.", [[frame(1), frame(2)]])
        case "five": return sent(film, "Five of them, in the order they come.", [(1...5).map { frame($0) }])
        case "many": return sent(film, "Twelve of them, in the order they come.", [(1...10).map { frame($0) }, (1...2).map { n in var f = frame(n + 10); f.n = n; return f }])
        case "titled": return sent(film, "Five moments.\n\n```moss-bot\n{\"type\":\"photos\",\"items\":[{\"file\":1,\"title\":\"The harbour\"},{\"file\":3,\"title\":\"Night\",\"caption\":\"Just before the end\"}]}\n```", [(1...5).map { frame($0) }])
        case "mixed": return sent("Send me the views and the plan.", "Here they are, with the plan.", [[
            frame(1, "Bay.jpg", CGSize(width: 640, height: 180), title: "The whole bay", caption: "From the lighthouse, on a clear morning"),
            ChatReplyFile(n: 2, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000),
            frame(3, "Tower.jpg", CGSize(width: 180, height: 640)),
            ChatReplyFile(n: 4, name: "Garden.jpg", picture: true, state: "ok", file: "file_" + String(repeating: "7", count: 32)),
            frame(5, "Steps.jpg", CGSize(width: 240, height: 320), title: "The steps"),
        ]])
        default: return nil
        }
    }

    private static func table(_ rows: [String]...) -> String {
        ([rows[0], rows[0].map { _ in "---" }] + rows.dropFirst()).map { "| " + $0.joined(separator: " | ") + " |" }.joined(separator: "\n")
    }
    static let four = table(["Model", "Coding", "Reasoning", "Price"], ["Ember 2", "82.4%", "91%", "$3"], ["**Sol Large**", "79.1%", "93.5%", "$12.50"], ["Astra Mini", "64%", "78.2%", "$0.40"])
    static let seven = table(["Train", "Leaves", "Arrives", "Changes", "Seats left", "Class", "Price"], ["Alfa 121", "8:05", "11:10", "0", "42", "Comfort", "€34.20"],
        ["Intercity 523", "9:35", "12:55", "0", "8", "Second", "€25.40"], ["Regional 4401", "10:12", "15:48", "2", "120", "Second", "€16.90"], ["Alfa 125", "12:05", "15:08", "0", "3", "Comfort", "€36.10"])

    /// Answers with a table of 2, 4 and 7 columns, long words, 30 rows, one still being written and a card's own; and the block that points
    /// to coding sessions. A page ending in `-end` shows its last column (`BotTable`).
    private static func tables(_ page: String, _ said: (String, [String]) -> [ChatMessage]) -> [ChatMessage]? {
        let trains = "Which trains go to Porto on Friday?"
        func block(_ json: String) -> String { "```moss-bot\n\(json)\n```" }
        switch page {
        case "table-two":
            return said("What does each plan cost?", ["Two of them fit what you need.", "Per month:", table(["Plan", "Price"], ["Starter", "€9"], ["Family", "€14.50"], ["Studio", "€120"]), "I'd take Family."])
        case "table-four":
            return said("How do the three new models compare?", ["Here are their results side by side.", four, "Sol reasons best, Ember is the better deal for code."])
        case "table-seven", "table-seven-end":
            return said(trains, ["All of these run on Friday.", seven, "The one at 8:05 is there before lunch."])
        case "table-words", "table-words-end":
            return said("What changed in the three packages?", ["The short version:", table(["Package", "What changed", "Where to read it"],
                ["`internationalisation-tools`", "Dates and numbers follow the language of the page, and a missing translation shows the English words **instead of its key**.", "[Release notes](https://example.org/notes)"],
                ["Accessibility", "Every control says its name.", "The guide, chapter 4"], ["Build", "Donaudampfschifffahrtsgesellschaft is wrapped whole.", "`docs/build.md`"])])
        case "table-thirty":
            let stops = ["Lisbon", "Coimbra", "Porto", "Braga", "Faro", "Évora", "Aveiro", "Viseu", "Guarda", "Beja"]
            let rows = (0..<30).map { i in ["\(i + 1). \(stops[i % 10])", "\(6 + i / 2):\(i % 2 == 1 ? "35" : "05")", "\(1 + i * 7 % 12)", i % 4 == 0 ? "Bikes allowed" : ""] }
            let lines = ([["Stop", "Leaves", "Platform", "Note"], ["---", "---", "---", "---"]] + rows).map { "| " + $0.joined(separator: " | ") + " |" }
            return said("List every stop with its times", ["Here is the whole list.", lines.joined(separator: "\n"), "That's all of them."])
        case "table-writing":
            return said(trains, ["All of these run on Friday.", seven.components(separatedBy: "| 15:48")[0]])
        case "table-card":
            return said("Show the prices in a card", ["Here they are.", "```openui-lang\nroot = Card([title, prices])\ntitle = CardHeader(\"Rooms\", \"Two nights\")\nprices = Table([\"Room\", \"Nights\", \"Total\"], [[\"Garden\", 2, 320], [\"Sea view\", 2, 380], [\"Attic\", 2, 95.5]])\n```"])
        case "sessions-one":
            return said("Where is the agent with the settings?", ["Here it is:", block(#"{"type":"session","id":"c2","title":"Settings page"}"#)])
        case "sessions-three":
            return said("What are the agents doing?", ["Three are open for you.", block(#"{"type":"session","id":"c3","title":"CI log","more":[{"id":"c2","title":"Settings page"},{"id":"c4","title":"Tag colour"}]}"#), "The last one needs an answer from you."])
        case "sessions-gone":
            return said("Open last week's session", ["It was this one:", block(#"{"type":"session","id":"c99","title":"Release notes for October"}"#)])
        case "code-links":
            return said("What does the extra usage cost?", ["## Extra paid usage\n\n- Default: 50 credits a minute\n- Fastest: 500 credits a minute", "Both are on [their price page](https://example.org/prices), which I read today.",
                table(["Plan", "A week", "Read more"], ["Pro", "5 h", "[Pro plan](https://example.org/pro)"], ["Business", "10 h", "[Business plan](https://example.org/business)"])])
        case "code-short":
            return said("What's the JSON you used for that?", ["It's this one:", "```json\n{\n  \"question\": \"Which theme?\",\n  \"many\": false,\n  \"options\": [\n    \"Plain\",\n    \"Soft pastel\",\n    \"Classic\"\n  ]\n}\n```", "Same picker as before."])
        case "code-long":
            return said("How do I call it from the site?", ["Put this in `prices.ts`:", "```ts\n// The prices of one city, newest first.\nimport { client } from \"./client\";\n\nexport async function prices(city: string, days = 7) {\n  const rows = await client.get<Price[]>(`/v1/cities/${encodeURIComponent(city)}/prices?days=${days}`);\n  if (rows.length === 0) throw new Error(\"No prices for \" + city);\n  return rows.sort((a, b) => b.at - a.at);\n}\n```", "It throws when a city has none, so catch that on the page."])
        case "code-steps":
            return said("How do I start the site here?", ["Three steps:", "1. Get the packages:\n\n   ```sh\n   bun install\n   ```\n\n2. Start it:\n\n   ```sh\n   PORT=4000 bun run dev --open\n   ```\n\n3. Open the page it names."])
        default: return nil
        }
    }

    private static func formulas(wide: Bool, _ said: (String, [String]) -> [ChatMessage]) -> [ChatMessage] {
        wide ? said("Show me the series and the areas", [
            #"The first terms:"#, #"$$e^x = 1 + x + \frac{x^2}{2!} + \frac{x^3}{3!} + \frac{x^4}{4!} + \frac{x^5}{5!} + \frac{x^6}{6!} + \cdots$$"#, #"$$(a+b)^2 = (a+b)(a+b) = a^2 + 2ab + b^2$$"#,
            "| Shape | Area |\n|---|---|\n| Circle | $\\pi r^2$ |\n| Triangle | $\\frac{1}{2}bh$ |\n| Ellipse | $\\pi ab$ |",
            #"This one stays as it was written: $\unknownsign{x}$."#])
        : said("How do I solve x² − 5x + 6 = 0?", [
            #"The roots of $ax^2+bx+c=0$ are"#, "$$\nx=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}\n$$",
            "With $a=1$, $b=-5$ and $c=6$:\n\n- $x_1=\\frac{5+1}{2}=3$\n- $x_2=\\frac{5-1}{2}=2$",
            "One ticket is $5, two are $10."])
    }
    /// One source for the conversation and the Code transcript, including an unfinished fraction.
    private static func formulaTable(_ page: String) -> ChatMessage {
        let heading = "| Cut | Share $\\frac{a}{b}$ | From 24 |\n|---|---|---|"
        let half = "| Half | Use $\\frac{1}{2}$ | 12 |"
        let source: String
        switch page {
        case "basic-formulas-gridwide":
            source = """
                | Cut | Share $\\frac{a}{b}$ | From 24 | From 36 | From 48 | From 60 | From 72 | From 96 |
                |---|---|---|---|---|---|---|---|
                | Half | Use $\\frac{1}{2}$ | 12 | 18 | 24 | 30 | 36 | 48 |
                | Third | Use $\\frac{1}{3}$ | 8 | 12 | 16 | 20 | 24 | 32 |
                """
        case "basic-formulas-gridhead": source = heading
        case "basic-formulas-gridwriting": source = "\(heading)\n\(half)\n| Third | Use $\\frac{1}{"
        default: source = "\(heading)\n\(half)\n| Third | Use $\\frac{1}{3}$ | 8 |\n| All | Use $1$ | 24 |"
        }
        var answer = ChatMessage(id: "basic-reply", role: .bot, text: source, at: SampleData.ago(60))
        answer.coming = page.hasSuffix("writing") || page.hasSuffix("head")
        return answer
    }

    /// The same as an answer in MOSS Code.
    static func codeAnswer(_ page: String) -> [ChatMessage]? {
        guard page.hasPrefix("answer-formulas") || page == "answer-reply-read" else { return nil }
        return messages("basic-" + page.dropFirst("answer-".count))?.map { source in
            var answer = source
            if answer.role == .bot { answer.role = .agent }
            return answer
        }
    }
}
#endif
