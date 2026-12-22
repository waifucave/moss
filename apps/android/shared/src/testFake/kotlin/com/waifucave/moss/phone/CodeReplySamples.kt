package com.waifucave.moss.phone

// The same questions and reply programs as the iPhone picture probe.
internal val codeReplyPages = mapOf(
    "controls" to ("Set up my next release." to
        "root = Card([CardHeader(\"Release schedule\"), Form(\"Release\",[FormControl(\"Channel\",Segments(\"channel\",[Option(\"test\",\"Testing\"),Option(\"stable\",\"Stable\")],\"test\")),FormControl(\"City\",Suggest(\"city\",[\"Porto\",\"Paris\"],\"Porto\")),FormControl(\"Publish on\",DatePicker(\"day\",\"2027-01-14\")),FormControl(\"Notify reviewers\",Toggle(\"notify\",true))],Buttons([Button(\"Draft schedule\")]))])"),
    "progress" to ("What is left before launch?" to
        "root = Card([CardHeader(\"Checks before launch\"), Badge(\"In review\"), Checklist([\"Run the test suite\",\"Check release notes\",\"Verify the installer\"],[\"Run the test suite\"]), Help(\"What counts as verified?\",\"Open the signed build on a clean environment.\")])"),
    "calculator" to ("Let me vary the team size and price." to
        "\$people = 4\n\$price = 20\nroot = Card([CardHeader(\"Monthly estimate\"), FormControl(\"People\", Slider(\"people\",1,32,1,\$people)), FormControl(\"Monthly price per person\",Slider(\"price\",5,100,5,\$price)), Stack([Stat(\"Monthly · EUR\",\$price*\$people),Stat(\"Yearly · EUR\",\$price*\$people*12)],\"row\")])"),
    "discovery" to ("Help me compare storage plans." to
        "root = Card([CardHeader(\"Storage plans\"), Explorer(\"Choose a plan\",[Item(\"Personal\",\"100 GB · €4 monthly\",\"For one person\",\"Individual\"),Item(\"Studio\",\"500 GB · €12 monthly\",\"For five people\",\"Team\"),Item(\"Office\",\"2 TB · €32 monthly\",\"Shared library\",\"Team\")],\"grid\")])"),
    "draft" to ("Show me an editable retry helper." to
        "root = Card([CardHeader(\"Retry a request\"), Draft(\"code\",\"TypeScript\",\"async function retry(task: () => Promise<void>) {\\n  try { await task() }\\n  catch { await task() }\\n}\"),Copy(\"bun test retry.test.ts\")])"),
    "mail" to ("Draft an email asking for a second review." to
        "root = Card([CardHeader(\"Review request\"), Draft(\"email\",\"One more look at the release notes\",\"Could you check the install steps before Thursday? I updated the section on signing in.\")])"),
    "study" to ("Test me on Spanish greetings." to
        "root = Card([CardHeader(\"Practice Spanish\"), Quiz([Question(\"How do you say good morning?\",[\"Buenas noches\",\"Buenos días\",\"Buenas tardes\"],\"Buenos días\",\"Use it before lunch.\",\"Think of the word for day.\")]),Deck([Flashcard(\"Hasta mañana\",\"See you tomorrow\")])])"),
    "functions" to ("Plot these two functions for me." to
        "root = Card([CardHeader(\"Curve intersections\"), Equation(\"x^2 = 2x + 3\"),Grapher([\"x^2\",\"2*x+3\"])])"),
    "physics" to ("How far does the ball travel?" to
        "root = Card([CardHeader(\"Projectile motion\"), Trajectory(20,45)])"),
    "flow" to ("Diagram the review process." to
        "root = Card([CardHeader(\"Change review\"), Flow([Step(\"Review\",\"Check the proposed change against the brief.\",[\"Revise\",\"Accept\"]),Step(\"Revise\",\"Address the remaining comments.\",[\"Review\"]),Step(\"Accept\",\"Ready for the next build.\",[])])])"),
    "breakdown" to ("Break down storage by type and folder." to
        "root = Card([CardHeader(\"Storage use\"), Breakdown(\"By type · GB\",[Slice(\"Images\",42),Slice(\"Video\",31),Slice(\"Other\",12)],\"pie\"), Breakdown(\"By folder · GB\",[Slice(\"Design\",35),Slice(\"Source\",29),Slice(\"Archive\",21)],\"bars\")])"),
    "scatter" to ("How does load relate to latency?" to
        "root = Card([CardHeader(\"Request latency\"), Plot(\"Sampled requests\",[Point(1,35),Point(3,52),Point(4,44),Point(5,70),Point(6,63),Point(8,105),Point(9,115)],\"scatter\",\"Requests\",\"ms\")])"),
    "markets" to ("Show a sample market chart." to
        "root = Card([CardHeader(\"Example daily closes\"), Stock(\"Example shares · EUR\",[Point(0,42,\"Mon\"),Point(1,47,\"Tue\"),Point(2,45,\"Wed\"),Point(3,48,\"Thu\"),Point(4,50,\"Fri\")],\"Sample · Friday\")])"),
    "time" to ("Compare local times and show a conversion example." to
        "root = Card([CardHeader(\"Planning a call\"), Clock([\"Europe/Lisbon\",\"Asia/Tokyo\"],\"2027-01-08T12:15:00Z\"), Exchange(\"EUR\",\"JPY\",160,\"Sample rate\")])"),
    "weather" to ("Preview a match dashboard." to
        "root = Card([CardHeader(\"Match day\"), Weather(\"Lisbon\",\"18 °C · Clear\",[Reading(\"15:00\",\"19 °C\",\"Sunny\"),Reading(\"18:00\",\"16 °C\",\"Clear\")],\"Sample · 14:00\"), Scoreboard(\"North\",\"South\",\"Half time\",\"Sample · 14:00\",2,1)])"),
    "tracking" to ("Mock up my flight and luggage updates." to
        "root = Card([CardHeader(\"Travel updates\"), Tracking(\"flight\",\"Evening flight\",[Reading(\"21:30\",\"Departed\",\"Friday · Lisbon\"),Reading(\"00:15\",\"Estimated arrival\",\"Saturday · Paris\")],\"Sample · 22:00\"), Tracking(\"package\",\"Baggage transfer\",[Reading(\"20:55\",\"Loaded\")],\"Sample · 21:00\")])"),
    "places" to ("Show the stops on a coordinate map." to
        "root = Card([CardHeader(\"Museum walk\"), Places([Pin(\"Museum\",38.696,-9.207,\"West entrance\"),Pin(\"Gardens\",38.699,-9.203,\"Main gate\"),Pin(\"Tower\",38.692,-9.216,\"Riverside\")],\"Example itinerary\")])"),
    "offers" to ("Show an example restaurant search." to
        "root = Card([CardHeader(\"Dinner on Friday\"), Offers(\"restaurants\",\"Tables for two\",[Item(\"Market Hall\",\"19:30 · Terrace\",\"Check with the host\",\"Terrace\"),Item(\"Garden Room\",\"20:00 · Inside\",\"Step-free access\",\"Inside\")],\"Sample times\")])"),
    "media" to ("Add pronunciation and chapters to the lesson." to
        "root = Card([CardHeader(\"Lesson notes\"), Entity(\"Phonetics\",\"The study of speech sounds.\",null,\"book\"),Pronounce(\"A piece of lead\",\"en\",\"lead rhymes with red\"),Video(\"Vowel sounds\",null,[0,45,95])])"),
    "reservation" to ("Let me review a sample dinner booking." to
        "root = Card([CardHeader(\"Choose a dinner time\"), Reservation(\"Garden Room\",\"2027-01-08\",2,[Item(\"18:30\",\"Main room\"),Item(\"19:30\",\"Terrace\"),Item(\"20:00\",\"Window table\")],\"Sample availability\")])"),
    "routes" to ("Compare two sample journeys." to
        "root = Card([CardHeader(\"Getting to the park\"), Route(\"From the library\",[Item(\"Walk\",\"24 min · 1.8 km\",\"Walk via the river path\"),Item(\"Bus\",\"16 min · €2\",\"Line 5 to the gardens\")],\"Example routes\")])"),
    "table" to ("Can I sort the shipping costs?" to
        "root = Card([CardHeader(\"Delivery estimates\"), DataTable([\"Region\",\"Days\",\"Shipping · EUR\"],[[\"Portugal\",2,4],[\"Spain\",4,9],[\"France\",6,15],[\"Italy\",7,null]])])"),
    "compare" to ("Compare outbound flights." to
        "root = Card([CardHeader(\"Sample fares\"), Offers(\"flights\",\"Friday · Lisbon to Paris\",[Item(\"Morning\",\"08:15 – 11:45 · €96 per person\",\"Direct · cabin bag included\"),Item(\"Evening\",\"19:00 – 22:30 · €112 per person\",\"Direct · checked bag included\")],\"Example fares\")])"),
    "gallery" to ("Compare the light and dark icons." to
        "root = Card([CardHeader(\"App artwork\"), Gallery([Picture(\"Icon 1\",\"First option\"),Picture(\"Icon 2\",\"Second option\")])])"),
)
