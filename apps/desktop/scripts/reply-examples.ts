// Inputs to the two offscreen transcript probes. The real renderers parse all of these.
export const replyExamples = [
  {
    key: "notes", bot: "cobalt", phrase: "What do I need to check before Friday’s release?", title: "Release checklist",
    program: `root = Card([title, summary, note, Separator(), tasks])
title = CardHeader("Friday’s release", "Version 2.4")
summary = TextContent("The **build passed**. Two checks are still open.")
note = Callout("Start with sign-in", "Test the redirect in a fresh browser session.", "info")
tasks = List([ListItem("Check sign-in", "Open the login page after signing out"), ListItem("Review release notes", "Compare the draft with the changes", @ToAssistant("Review notes"))])`,
  },
  {
    key: "fields", bot: "onyx", phrase: "Can you help me draft a release note?", title: "Release note draft",
    program: `$kind = "fix"
$included = ["steps"]
root = Card([CardHeader("Release note"), form])
form = Form("Release note", [name, kind, message, extras], Buttons([Button("Draft note")]))
name = FormControl("Title", Input("title", "Short headline"))
kind = FormControl("Category", Select("kind", [Option("fix", "Fix"), Option("feature", "New feature")], "Choose", $kind))
message = FormControl("What changed?", TextArea("details", "Describe the change"))
extras = FormControl("Include", CheckBoxGroup("extras", [Option("steps", "Test steps"), Option("links", "References")], $included))`,
  },
  {
    key: "bars", bot: "ada", phrase: "Which test suite takes the longest?", title: "Test duration",
    program: `root = Card([CardHeader("Test duration", "Last successful run"), chart, note, actions])
chart = BarChart(["Unit", "API", "Browser", "Mobile"], [Series("Minutes", [3, 5, 12, 8])], "Minutes per suite")
note = TextContent("Browser tests take **12 minutes**, four more than mobile.")
actions = Buttons([Button("Find slow tests", null, "primary"), Button("Compare runs")])`,
  },
  {
    key: "lines", bot: "kite", phrase: "Did the dashboard get faster this week?", title: "Dashboard speed",
    program: `root = Card([CardHeader("Dashboard load time"), stats, trend])
stats = Stack([Stat("Monday", "2.4 s"), Stat("Friday", "1.5 s")], "row")
trend = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Mobile", [2.4, 2.2, 1.8, 1.7, 1.5]), Series("Desktop", [1.5, 1.3, 1.2, 1.1, 0.9])], "Median time in seconds")`,
  },
] as const;

export const replyFence = (program: string) => ["```openui-lang", program, "```"].join("\n");
