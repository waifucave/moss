#if DEBUG
import UIKit

enum BasicReplySamples {
    static func messages(_ page: String) -> [ChatMessage]? {
        let prompt: String, data: String
        var files: [ChatReplyFile] = []
        func part(_ json: String) -> String { "```moss-bot\n\(json)\n```" }
        func said(_ prompt: String, _ pieces: [String]) -> [ChatMessage] {
            [ChatMessage(id: "basic-request", role: .user, text: prompt, at: SampleData.ago(100)),
             ChatMessage(id: "basic-reply", role: .bot, text: pieces.joined(separator: "\n\n"), at: SampleData.ago(80))]
        }
        switch page {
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
        case "basic-words-list":
            return said("What do I need for it?", [
                "Not much, and you may have most of it at home.",
                "For two people:\n\n- 300 g cooked rice\n- 3 eggs\n- 2 spring onions\n- Soy sauce",
                "Shall I add the onions to your list?"])
        case "basic-words-table":
            return said("Which train should I take on Friday?", [
                "There are three good ones.",
                "All of them are direct:\n\n| Leaves | Arrives | Price |\n|---|---|---|\n| 8:05 | 11:10 | €24 |\n| 9:35 | 12:40 | €31 |\n| 12:05 | 15:10 | €19 |",
                "I'd take the one at 9:35: you arrive before lunch."])
        case "basic-words-all":
            return said("Can you show all the moss-bot stuff you have", [
                "Here are the five forms I can use. I've shown the three I can demo right now.",
                "**1. Choices.** Tap a button and it sends those exact words.",
                part(#"{"type":"choices","items":["Morning","Afternoon","Evening"]}"#),
                "**2. Links.** Tap to open a real public web page.",
                part(#"{"type":"links","items":[{"title":"Serious Eats","caption":"Recipes and kitchen science","url":"https://www.seriouseats.com/"},{"title":"BBC Good Food","caption":"Everyday recipes","url":"https://www.bbcgoodfood.com/"}]}"#),
                "**3. Map.** Pins for places I know.",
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
            prompt = "Show me the icon options."
            data = #"{"type":"photos","items":[{"file":1,"title":"Ball","caption":"The original expression"},{"file":2,"title":"Wink","caption":"One eye closed"}]}"#
            files = [1,2].map { i in
                ChatReplyFile(n: i, name: "Icon \(i)", picture: true, state: "ok",
                              preview: UIImage(named: "AppIconPreview\(i)")?.pngData()?.base64EncodedString())
            }
        case "basic-map":
            prompt = "Show me a few stops for a walk in Lisbon."
            data = #"{"type":"map","items":[{"title":"Rossio","caption":"Start at the fountain","lat":38.7139,"lon":-9.1394},{"title":"Santa Catarina","caption":"Stop at the viewpoint","lat":38.7093,"lon":-9.1474},{"title":"Praça do Comércio","caption":"Finish by the river","lat":38.7075,"lon":-9.1365}]}"#
        default: return nil
        }
        return [ChatMessage(id: "basic-request", role: .user, text: prompt, at: SampleData.ago(100)),
                ChatMessage(id: "basic-reply", role: .bot, text: "```moss-bot\n\(data)\n```", at: SampleData.ago(80), files: files)]
    }
}
#endif
