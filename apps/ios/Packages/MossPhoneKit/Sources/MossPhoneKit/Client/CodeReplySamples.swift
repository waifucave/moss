#if DEBUG
import UIKit

// Native transcript fixtures, shared with the desktop picture probe.
enum CodeReplySamples {
    // Use the two appearances of the mark shipped in the shared package.
    // The alternate bot app icons aren't in the coding app's asset catalogue.
    static var artwork: [ChatReplyFile] {
        [UIUserInterfaceStyle.light, .dark].enumerated().map { index, style in
            let traits = UITraitCollection(userInterfaceStyle: style)
            let image = UIImage(named: "moss-code", in: .module, compatibleWith: traits)
            return ChatReplyFile(n: index + 1, name: "Icon \(index + 1)", picture: true, state: "ok",
                                 preview: image?.pngData()?.base64EncodedString())
        }
    }

    static let pages: [String: (question: String, program: String)] = [
        "controls": ("Set up my next release.",
            "root = Card([CardHeader(\"Release schedule\"), Form(\"Release\",[FormControl(\"Channel\",Segments(\"channel\",[Option(\"test\",\"Testing\"),Option(\"stable\",\"Stable\")],\"test\")),FormControl(\"City\",Suggest(\"city\",[\"Porto\",\"Paris\"],\"Porto\")),FormControl(\"Publish on\",DatePicker(\"day\",\"2027-01-14\")),FormControl(\"Notify reviewers\",Toggle(\"notify\",true))],Buttons([Button(\"Draft schedule\")]))])"),
        "progress": ("What is left before launch?",
            "root = Card([CardHeader(\"Checks before launch\"), Badge(\"In review\"), Checklist([\"Run the test suite\",\"Check release notes\",\"Verify the installer\"],[\"Run the test suite\"]), Help(\"What counts as verified?\",\"Open the signed build on a clean environment.\")])"),
        "calculator": ("Let me vary the team size and price.",
            "$people = 4\n$price = 20\nroot = Card([CardHeader(\"Monthly estimate\"), FormControl(\"People\", Slider(\"people\",1,32,1,$people)), FormControl(\"Monthly price per person\",Slider(\"price\",5,100,5,$price)), Stack([Stat(\"Monthly · EUR\",$price*$people),Stat(\"Yearly · EUR\",$price*$people*12)],\"row\")])"),
        "discovery": ("Help me compare storage plans.",
            "root = Card([CardHeader(\"Storage plans\"), Explorer(\"Choose a plan\",[Item(\"Personal\",\"100 GB · €4 monthly\",\"For one person\",\"Individual\"),Item(\"Studio\",\"500 GB · €12 monthly\",\"For five people\",\"Team\"),Item(\"Office\",\"2 TB · €32 monthly\",\"Shared library\",\"Team\")],\"grid\")])"),
        "draft": ("Show me an editable retry helper.",
            "root = Card([CardHeader(\"Retry a request\"), Draft(\"code\",\"TypeScript\",\"async function retry(task: () => Promise<void>) {\\n  try { await task() }\\n  catch { await task() }\\n}\"),Copy(\"bun test retry.test.ts\")])"),
        "mail": ("Draft an email asking for a second review.",
            "root = Card([CardHeader(\"Review request\"), Draft(\"email\",\"One more look at the release notes\",\"Could you check the install steps before Thursday? I updated the section on signing in.\")])"),
        "study": ("Test me on Spanish greetings.",
            "root = Card([CardHeader(\"Practice Spanish\"), Quiz([Question(\"How do you say good morning?\",[\"Buenas noches\",\"Buenos días\",\"Buenas tardes\"],\"Buenos días\",\"Use it before lunch.\",\"Think of the word for day.\")]),Deck([Flashcard(\"Hasta mañana\",\"See you tomorrow\")])])"),
        "functions": ("Plot these two functions for me.",
            "root = Card([CardHeader(\"Curve intersections\"), Equation(\"x^2 = 2x + 3\"),Grapher([\"x^2\",\"2*x+3\"])])"),
        "physics": ("How far does the ball travel?",
            "root = Card([CardHeader(\"Projectile motion\"), Trajectory(20,45)])"),
        "flow": ("Diagram the review process.",
            "root = Card([CardHeader(\"Change review\"), Flow([Step(\"Review\",\"Check the proposed change against the brief.\",[\"Revise\",\"Accept\"]),Step(\"Revise\",\"Address the remaining comments.\",[\"Review\"]),Step(\"Accept\",\"Ready for the next build.\",[])])])"),
        "breakdown": ("Break down storage by type and folder.",
            "root = Card([CardHeader(\"Storage use\"), Breakdown(\"By type · GB\",[Slice(\"Images\",42),Slice(\"Video\",31),Slice(\"Other\",12)],\"pie\"), Breakdown(\"By folder · GB\",[Slice(\"Design\",35),Slice(\"Source\",29),Slice(\"Archive\",21)],\"bars\")])"),
        "scatter": ("How does load relate to latency?",
            "root = Card([CardHeader(\"Request latency\"), Plot(\"Sampled requests\",[Point(1,35),Point(3,52),Point(4,44),Point(5,70),Point(6,63),Point(8,105),Point(9,115)],\"scatter\",\"Requests\",\"ms\")])"),
        "markets": ("Show a sample market chart.",
            "root = Card([CardHeader(\"Example daily closes\"), Stock(\"Example shares · EUR\",[Point(0,42,\"Mon\"),Point(1,47,\"Tue\"),Point(2,45,\"Wed\"),Point(3,48,\"Thu\"),Point(4,50,\"Fri\")],\"Sample · Friday\")])"),
        "time": ("Compare local times and show a conversion example.",
            "root = Card([CardHeader(\"Planning a call\"), Clock([\"Europe/Lisbon\",\"Asia/Tokyo\"],\"2027-01-08T12:15:00Z\"), Exchange(\"EUR\",\"JPY\",160,\"Sample rate\")])"),
        "weather": ("Preview a match dashboard.",
            "root = Card([CardHeader(\"Match day\"), Weather(\"Lisbon\",\"18 °C · Clear\",[Reading(\"15:00\",\"19 °C\",\"Sunny\"),Reading(\"18:00\",\"16 °C\",\"Clear\")],\"Sample · 14:00\"), Scoreboard(\"North\",\"South\",\"Half time\",\"Sample · 14:00\",2,1)])"),
        "tracking": ("Mock up my flight and luggage updates.",
            "root = Card([CardHeader(\"Travel updates\"), Tracking(\"flight\",\"Evening flight\",[Reading(\"21:30\",\"Departed\",\"Friday · Lisbon\"),Reading(\"00:15\",\"Estimated arrival\",\"Saturday · Paris\")],\"Sample · 22:00\"), Tracking(\"package\",\"Baggage transfer\",[Reading(\"20:55\",\"Loaded\")],\"Sample · 21:00\")])"),
        "places": ("Show the stops on a coordinate map.",
            "root = Card([CardHeader(\"Museum walk\"), Places([Pin(\"Museum\",38.696,-9.207,\"West entrance\"),Pin(\"Gardens\",38.699,-9.203,\"Main gate\"),Pin(\"Tower\",38.692,-9.216,\"Riverside\")],\"Example itinerary\")])"),
        "offers": ("Show an example restaurant search.",
            "root = Card([CardHeader(\"Dinner on Friday\"), Offers(\"restaurants\",\"Tables for two\",[Item(\"Market Hall\",\"19:30 · Terrace\",\"Check with the host\",\"Terrace\"),Item(\"Garden Room\",\"20:00 · Inside\",\"Step-free access\",\"Inside\")],\"Sample times\")])"),
        "media": ("Add pronunciation and chapters to the lesson.",
            "root = Card([CardHeader(\"Lesson notes\"), Entity(\"Phonetics\",\"The study of speech sounds.\",null,\"book\"),Pronounce(\"A piece of lead\",\"en\",\"lead rhymes with red\"),Video(\"Vowel sounds\",null,[0,45,95])])"),
        "reservation": ("Let me review a sample dinner booking.",
            "root = Card([CardHeader(\"Choose a dinner time\"), Reservation(\"Garden Room\",\"2027-01-08\",2,[Item(\"18:30\",\"Main room\"),Item(\"19:30\",\"Terrace\"),Item(\"20:00\",\"Window table\")],\"Sample availability\")])"),
        "routes": ("Compare two sample journeys.",
            "root = Card([CardHeader(\"Getting to the park\"), Route(\"From the library\",[Item(\"Walk\",\"24 min · 1.8 km\",\"Walk via the river path\"),Item(\"Bus\",\"16 min · €2\",\"Line 5 to the gardens\")],\"Example routes\")])"),
        "table": ("Can I sort the shipping costs?",
            "root = Card([CardHeader(\"Delivery estimates\"), DataTable([\"Region\",\"Days\",\"Shipping · EUR\"],[[\"Portugal\",2,4],[\"Spain\",4,9],[\"France\",6,15],[\"Italy\",7,null]])])"),
        "compare": ("Compare outbound flights.",
            "root = Card([CardHeader(\"Sample fares\"), Offers(\"flights\",\"Friday · Lisbon to Paris\",[Item(\"Morning\",\"08:15 – 11:45 · €96 per person\",\"Direct · cabin bag included\"),Item(\"Evening\",\"19:00 – 22:30 · €112 per person\",\"Direct · checked bag included\")],\"Example fares\")])"),
        "gallery": ("Compare the light and dark icons.",
            "root = Card([CardHeader(\"App artwork\"), Gallery([Picture(\"Icon 1\",\"First option\"),Picture(\"Icon 2\",\"Second option\")])])"),
    ]
}
#endif
