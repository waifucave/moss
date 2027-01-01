package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.CoreException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.*
import org.junit.Test

class CodeToolsTest {
    @Test fun refusalsOfChangesKeepTheEnvironmentsWords() = runBlocking {
        val calls = EngineCalls({ _, _ -> throw EngineRpcError(-32001L, "The folder is read only.") }) { it }
        suspend fun refused(act: suspend () -> Unit) {
            try { act(); fail("the change was refused") }
            catch (e: EnvironmentRefused) { assertEquals("The folder is read only.", e.words) }
        }
        refused { calls.saveNote("one", "notes", "a change") }
        refused { calls.moveToProject("one", null) }
        refused { calls.tellProject("one", "Please check", "id") }
        refused { calls.setStyle("one", "plain") }
        refused { calls.openRun("Studio", "one") }
        refused { calls.changeFolder("one", "/Users/sam/notes") }
        refused { calls.switchBranch("one", "main", false) }
        refused { calls.goBack("one", "point", "now") }
        refused { calls.createPr("one", null, null, null, false) }
        refused { calls.openTerminal("one", "Studio", 80, 24) }
        refused { calls.cloneRepo("Studio", "waifucave/moss") }
        refused { calls.adopt("one") }
        refused { calls.stopTask("one", "tests") }
        refused { calls.clearTasks("one") }
        refused { calls.pin("one", 3, true) }
        refused { calls.answerProposal("one", "p", true) }
        refused { calls.markSeen("one", "notes", "mark", true) }
        refused { calls.openPage("one", "http://localhost:3000", null) }
        refused { calls.dismissQuestion("one", 3) }
        refused { calls.closeTerminal("one", "tab") }
        refused { calls.stopClone("Studio", "clone") }
        refused { calls.unlinkPr("one", "https://github.com/waifucave/moss/pull/1") }
        refused { calls.setCompactAt("one", 32_000) }
        refused { calls.connectorSignIn("one", "issues") }
    }

    @Test fun anUpdateThatNeedsAChoiceOrFailedSaysWhy() = runBlocking {
        var result = """{"updated":[],"offered":[{"id":"notes","to":"2","why":"new"}],"failed":[{"id":"music","to":"","why":"Source unavailable"}]}"""
        val calls = EngineCalls({ _, _ -> Decode.parse(result) }) { it }
        assertEquals(listOf(PluginUpgrade("notes", "2", "new"), PluginUpgrade("music", "", "Source unavailable", failed = true)), calls.upgrades())
        for ((key, why) in listOf("offered" to "Unpin it to update", "failed" to "This version is incomplete")) {
            result = """{"updated":[{"id":"other"}],"$key":[{"id":"notes","why":"$why"}]}"""
            try { calls.updatePlugin("notes"); fail("the change was refused") }
            catch (e: EnvironmentRefused) { assertEquals(why, e.words) }
        }
        result = """{"updated":[],"offered":[{"id":"notes","why":"already waiting for your yes on its card"}]}"""
        assertEquals(PluginResult.Card, calls.updatePlugin("notes"))
        val refused = EngineCalls({ _, _ -> throw EngineRpcError(-32001L, "This version is fixed.") }) { it }
        try { refused.pinPlugin("notes", false); fail("the change was refused") }
        catch (e: EnvironmentRefused) { assertEquals("This version is fixed.", e.words) }
    }

    @Test fun automaticMeansNullAndRestoreUsesThePreview() = runBlocking {
        val calls = EngineCalls({ method, p ->
            when (method) {
                "session.context" -> {
                    assertEquals(true, p["parts"].bool())
                    Decode.parse("""{"tokens":45,"window":100,"measured":false,"fill":{"parts":{"messages":40,"skills":5},"items":{"skills":[{"name":"notes","tokens":5}]}}}""")
                }
                "session.setCompactAt" -> {
                    assertEquals("""{"id":"s","size":null}""", p.toString())
                    Decode.parse("""{"ok":true}""")
                }
                "session.pointLook" -> Decode.parse("""{"now":"snapshot","total":1,"after":1,"files":[{"path":"notes","what":"goes","after":true}]}""")
                "session.goBack" -> {
                    assertEquals("snapshot", p["now"].str())
                    Decode.parse("""{"files":1}""")
                }
                else -> error(method)
            }
        }) { it }
        assertEquals(listOf("notes" to 5L), calls.context("s").parts.last().items)
        calls.setCompactAt("s", null)
        val preview = calls.pointLook("s", "p")
        assertTrue(preview.files.single().second.contains("Remove"))
        assertEquals(1L, calls.goBack("s", "p", preview.now))
    }

    @Test fun comparisonKeepsItsMarkAndUsesTheOfferedTarget() = runBlocking {
        val calls = EngineCalls({ method, p ->
            when (method) {
                "session.diff" -> {
                    assertEquals("last commit", p["target"].str())
                    Decode.parse("""{"base":"main","target":"last commit","files":[{"path":"file","status":"modified","mark":"v1","hunks":[{"header":"@@","lines":[{"kind":"add","new":4,"text":"Added"}]}]}]}""")
                }
                "session.markSeen" -> {
                    assertEquals("file", p["path"].str())
                    assertEquals("v1", p["mark"].str())
                    Decode.parse("""{"ok":true}""")
                }
                else -> error(method)
            }
        }) { "shown $it" }
        val file = calls.compare("s", "main", "last commit").files.single()
        assertEquals(4L, file.lines.last().new)
        calls.markSeen("s", file.sourcePath, requireNotNull(file.mark), true)
    }

    @Test fun editsCarryOnlyChangedFieldsAndRunsStayOnTheNamedEnvironment() = runBlocking {
        val calls = EngineCalls({ method, p ->
            when (method) {
                "projects.edit" -> {
                    assertEquals("""{"goal":"Ship","pinned":true}""", p["patch"].toString())
                    Decode.parse("""{"ok":true}""")
                }
                "coderoutines.runNow" -> {
                    assertEquals("Laptop", p["computer"].str())
                    assertEquals("r_morning", p["id"].str())
                    Decode.parse("""{"session":"c9"}""")
                }
                else -> error(method)
            }
        }) { it }
        val project = ProjectInfo("c1", "Notes", "Studio", "home/Studio/notes")
        calls.saveProject(project, project.copy(goal = "Ship", pinned = true))
        assertEquals("c9", calls.runRoutine(CodingRoutine("r_morning", "Laptop", "Morning", "0 9 * * *", "home/Laptop/notes", "moss-code")))
    }

    @Test fun aFileIsSavedAsItWasOpenedAndWhatChangedIsSaid() = runBlocking {
        val asked = mutableListOf<JsonElement>()
        var answer = """{"saved":true,"size":4,"modified":9}"""
        val calls = EngineCalls({ method, p -> assertEquals("session.saveFile", method); asked += p; Decode.parse(answer) }) { it }
        assertEquals(FileSaved.Yes(FileStamp(4, 9)), calls.saveFile("c1", "notes.md", "Mine".toByteArray(), FileStamp(3, 7)))
        assertEquals(Decode.parse("""{"id":"c1","path":"notes.md","data":"TWluZQ==","was":{"size":3,"modified":7}}"""), asked.last())
        answer = """{"saved":false,"why":"changed"}"""
        assertEquals(FileSaved.Not(gone = false), calls.saveFile("c1", "notes.md", "Mine".toByteArray(), FileStamp(3, 7)))
        answer = """{"saved":false,"why":"gone"}"""
        assertEquals(FileSaved.Not(gone = true), calls.saveFile("c1", "notes.md", "Mine".toByteArray(), null))
        assertEquals(null, asked.last()["was"])
        val refusing = EngineCalls({ _, _ -> throw EngineRpcError(-32001, "Laptop doesn't let another environment do this at its level") }) { it }
        val why = try { refusing.saveFile("c1", "notes.md", "Mine".toByteArray(), null); null } catch (e: EnvironmentRefused) { e.words }
        assertEquals("Laptop doesn't let another environment do this at its level", why)
        // The call's time ran out: a card may still wait for the person.
        val slow = EngineCalls({ _, _ -> throw CoreException.Timeout("no answer in time") }) { it }
        assertEquals(FileSaved.Unanswered, slow.saveFile("c1", "notes.md", "Mine".toByteArray(), null))
    }

    @Test fun aPageIsPointedAtAndShownAsAPhonesOnTheEnvironmentItIsOn() = runBlocking {
        val asked = mutableListOf<Pair<String, JsonElement>>()
        val calls = EngineCalls({ method, p ->
            asked += method to p
            Decode.parse(when {
                method == "browser.device" -> """{"ok":true}"""
                p["of"] == null -> """{"title":"Shop","url":"https://example.com","width":390.5,"height":844,"parts":[{"x":1,"y":2.5,"width":30,"height":40,"kind":"button","name":"Pay"}],"picture":{"format":"jpeg","data":"AQID"}}"""
                else -> """{"words":"Pay\nnow","place":"main"}"""
            })
        }) { it }
        val page = calls.pointAt("t1", "Laptop")
        assertEquals(390.5, page.width, 0.0); assertEquals(PagePart(PageArea(1.0, 2.5, 30.0, 40.0), "button", "Pay"), page.parts.single())
        assertEquals(PartWords("Pay\nnow", "main"), calls.pointed("t1", PageChoice.Part(0), "Laptop"))
        calls.pointed("t1", PageChoice.Marked(PageArea(1.0, 2.0, 3.0, 4.0)), null)
        calls.showAs("t1", "s1", PageDevice.of(PageDevice.Kind.phone), "Laptop")
        calls.showAs("t1", "s1", null, null)
        assertEquals(listOf(
            """{"id":"t1","computer":"Laptop"}""", """{"id":"t1","of":0,"computer":"Laptop"}""", """{"id":"t1","of":{"x":1.0,"y":2.0,"width":3.0,"height":4.0}}""",
            """{"id":"t1","stream":"s1","device":{"kind":"phone","width":390,"height":844},"computer":"Laptop"}""", """{"id":"t1","stream":"s1"}"""), asked.map { it.second.toString() })
    }

    @Test fun aTabsPictureIsAskedForByWhatIsHereAndEachRefusalIsToldApart() = runBlocking {
        val asked = mutableListOf<String>()
        var answer = """{"image":{"number":4,"width":2,"height":1,"data":"AQID"}}"""
        var refusal: Exception? = null
        val calls = EngineCalls({ method, p -> asked += "$method $p"; refusal?.let { throw it }; Decode.parse(answer) }) { it }
        val first = calls.tabPicture("t1", null, null)!!
        assertEquals(4L, first.number); assertArrayEquals(byteArrayOf(1, 2, 3), first.jpeg)
        answer = "{}"
        assertNull(calls.tabPicture("t1", 4, "Laptop"))
        assertEquals(listOf("""browser.picture {"id":"t1"}""", """browser.picture {"id":"t1","after":4,"computer":"Laptop"}"""), asked)
        refusal = EngineRpcError(-32004, "there's no tab t1")
        try { calls.tabPicture("t1", null, null); fail("the tab is gone") } catch (_: TabGone) {}
        // (-32600: another environment, whose MOSS is older.)
        for (code in listOf(-32601L, -32600L)) {
            refusal = EngineRpcError(code, "no")
            try { calls.tabPicture("t1", null, "Laptop"); fail("no such call there") } catch (_: TabPicturesNotOffered) {}
        }
        refusal = EngineRpcError(-32603, "a slip")
        try { calls.tabPicture("t1", null, null); fail("a slip") } catch (_: EngineRpcError) {}
        refusal = null; answer = """{"loading":true}"""
        try { calls.tabPicture("t1", 4, null); fail("the page has no picture yet") } catch (_: TabPageLoading) {}
        refusal = EngineRpcError(-32600, "The page has changed.")
        try { calls.pointed("t1", PageChoice.Part(0), null); fail("the page went on") } catch (_: PageChanged) {}
    }

    @Test fun archiveShowsOnlyTheTwoMessageKindsAndKeepsTheCursor() = runBlocking {
        val calls = EngineCalls({ _, _ ->
            Decode.parse("""{"events":[{"type":"user_message","text":"Hello","seq":1},{"type":"other"},{"type":"assistant_message","text":"Hi","seq":3}],"cursor":"more"}""")
        }) { "shown $it" }
        val page = calls.archivedMessages("one", null)
        assertEquals("more", page.cursor)
        assertEquals(listOf("shown Hello", "shown Hi"), page.items.map { it.detail })
    }

    @Test fun leavingATabPausesWithoutClosingAndReturningReplacesTheHistory() = runBlocking {
        val seen = mutableListOf<Boolean?>()
        val calls = EngineCalls({ method, p ->
            assertEquals("terminal.join", method)
            assertEquals("session", p["session"].str())
            assertEquals("tab", p["terminalId"].str())
            seen.add(p["watch"].bool())
            Decode.parse(if (seen.size == 1) """{"data":"First"}""" else """{"data":"Latest"}""")
        }) { it }
        calls.joinTerminal("session", "tab")
        calls.pauseTerminal("session", "tab")
        assertEquals("First", calls.terminalText.value["tab"]?.data)
        calls.joinTerminal("session", "tab")
        assertEquals("Latest", calls.terminalText.value["tab"]?.data)
        assertEquals(listOf(null, false, null), seen)
    }

    @Test fun eachTerminalOperationNamesItsSession() = runBlocking {
        val methods = mutableListOf<String>()
        val calls = EngineCalls({ method, p ->
            methods += method
            assertEquals("s", p["session"].str())
            if (method == "terminal.open") Decode.parse("""{"terminalId":"tab"}""") else {
                assertEquals("tab", p["terminalId"].str())
                Decode.parse("""{"ok":true}""")
            }
        }) { it }
        val tab = calls.openTerminal("s", "Studio", 80, 24)
        calls.terminalEvent(Decode.parse("""{"terminalId":"tab","data":"Ready"}"""))
        assertEquals("Ready", calls.terminalText.value[tab]?.data)
        calls.resizeTerminal("s", tab, 60, 28)
        calls.writeTerminal("s", tab, "hello", true)
        calls.closeTerminal("s", tab)
        assertTrue(calls.terminalText.value.isEmpty())
        assertEquals(listOf("terminal.open", "terminal.resize", "terminal.write", "terminal.close"), methods)
    }

    @Test fun installAndSignOutUseTheExistingCardPaths() = runBlocking {
        val calls = EngineCalls({ method, p ->
            when (method) {
                "plugin.install" -> {
                    assertEquals("part", p["source"]["from"].str())
                    assertEquals("moss/notes", p["source"]["id"].str())
                }
                "plugin.auth.signOut" -> assertEquals(true, p["card"].bool())
                else -> error(method)
            }
            Decode.parse("""{"applied":false,"card":"pending"}""")
        }) { it }
        assertEquals(PluginResult.Card, calls.install(PluginSourceChoice.BuiltIn("moss/notes")))
        assertEquals(PluginResult.Card, calls.signOut("notes", 0))
    }

    @Test fun aClosingCardIsPutAwayByItsOwnId() = runBlocking {
        val asked = mutableListOf<Pair<String, Map<String, Any?>>>()
        EngineCalls({ method, p -> asked += method to mapOf("id" to p["id"].str(), "card" to p["card"].str(), "keys" to p.keys.toSet()); Decode.parse("""{"ok":true}""") }) { it }.putAway("c1", "k1")
        assertEquals(listOf("session.putAway" to mapOf("id" to "c1", "card" to "k1", "keys" to setOf("id", "card"))), asked)
    }

    @Test fun proposalOnlySendsTheDecisionAndItsIdentity() = runBlocking {
        val calls = EngineCalls({ method, p ->
            assertEquals("session.answerProposal", method)
            assertEquals(setOf("id", "proposal", "start"), p.keys)
            assertEquals("c3", p["id"].str())
            assertEquals("p1", p["proposal"].str())
            Decode.parse(if (p["start"].bool() == true) """{"session":"c1"}""" else "{}")
        }) { it }
        assertEquals("c1", calls.answerProposal("c3", "p1", true))
        assertNull(calls.answerProposal("c3", "p1", false))
    }

    @Test fun newFileSearchAndCreationUseNamedCallsOnAnOfferingEngine() = runBlocking {
        val calls = EngineCalls({ method, p ->
            when (method) {
                "session.findFiles" -> {
                    assertEquals("c3", p["id"].str())
                    assertEquals("both", p["mode"].str())
                    assertEquals("page", p["cursor"].str())
                    assertEquals(30L, p["limit"].long())
                    Decode.parse("""{"hits":[{"path":"src/File.kt","folder":false,"line":7,"text":"Ready"}],"cut":true,"next":"two"}""")
                }
                "library.create" -> {
                    assertEquals("""{"name":"Notes","extension":"docx"}""", p.toString())
                    Decode.parse("""{"id":"made","name":"Notes.docx"}""")
                }
                else -> error(method)
            }
        }) { "shown $it" }
        calls.controls.value = PhoneControls(setOf("fileSearch", "libraryCreate"))
        val page = calls.findFiles("c3", "Ready", FileSearchMode.Both, "page")
        assertTrue(page.cut)
        assertEquals("two", page.next)
        assertEquals(FolderHit("src/File.kt", false, 7, "shown Ready"), page.hits.single())
        assertEquals(CreatedFile("made", "shown Notes.docx"), calls.createFile("Notes", NewLibraryFile.Document))
    }

    @Test fun addingAnIndexWaitsForAnEngineThatAsksFirst() = runBlocking {
        var requests = 0
        val calls = EngineCalls({ method, _ ->
            requests++
            assertEquals("plugin.index.add", method)
            Decode.parse("""{"applied":false,"card":"pending"}""")
        }) { it }
        val address = "https://example.invalid/catalogue"
        assertTrue(runCatching { calls.addIndex(address) }.isFailure)
        calls.controls.value = PhoneControls(setOf("indexApproval"))
        assertTrue(runCatching { calls.addIndex("http://example.invalid/catalogue") }.isFailure)
        assertTrue(runCatching { calls.addIndex("https://person@example.invalid/catalogue") }.isFailure)
        assertEquals(0, requests)
        assertEquals(PluginResult.Card, calls.addIndex(address))
        assertEquals(1, requests)
    }

    @Test fun voiceFramesAreSerialPcmWithOnlyTheTalkId() = runBlocking {
        val sent = mutableListOf<String>()
        val link = TalkCalls { method, params ->
            sent += method
            when (method) {
                "talk.phoneReady" -> { assertTrue(params.isEmpty()); Decode.parse("""{"on":true,"available":true}""") }
                "talk.phoneOpen" -> {
                    assertEquals(setOf("session"), params.keys)
                    Decode.parse("""{"id":"one","rate":24000,"until":10000}""")
                }
                "talk.phoneWrite" -> {
                    assertEquals(setOf("id", "pcm"), params.keys)
                    assertEquals("one", params["id"].str())
                    assertEquals(4800, java.util.Base64.getDecoder().decode(params["pcm"].str()!!).size)
                    Decode.parse("""{"ok":true}""")
                }
                "talk.phoneRead" -> {
                    assertEquals(setOf("id"), params.keys)
                    Decode.parse("""{"cut":true,"pcm":"AAA="}""")
                }
                "talk.phoneEnd" -> { assertEquals(setOf("id"), params.keys); Decode.parse("""{"ok":true}""") }
                else -> error(method)
            }
        }
        assertTrue(link.ready().available)
        val open = link.open("c1")
        assertEquals(PhoneTalk.RATE, open.rate)
        link.write(open.id, ByteArray(4800))
        val out = link.read(open.id)
        assertTrue(out.cut)
        assertEquals(2, out.pcm?.size)
        assertTrue(runCatching { link.write(open.id, ByteArray(24002)) }.isFailure)
        link.end(open.id)
        assertEquals(listOf("talk.phoneReady", "talk.phoneOpen", "talk.phoneWrite", "talk.phoneRead", "talk.phoneEnd"), sent)
    }

    @Test fun theHostChoosesTheMessageToRetry() = runBlocking {
        var requests = 0
        val calls = EngineCalls({ method, params ->
            requests++
            assertEquals("session.resend", method)
            assertEquals("""{"session":"c1"}""", params.toString())
            Decode.parse("""{"seq":42}""")
        }) { it }
        assertTrue(runCatching { calls.resend("c1") }.isFailure)
        calls.controls.value = PhoneControls(setOf("private"))
        assertEquals(42L, calls.resend("c1"))
        assertEquals(1, requests)
    }

    @Test fun chooseAnEnvironmentAndStartOnABranchThere() = runBlocking {
        val calls = EngineCalls({ method, p ->
            assertEquals("Studio", p["computer"].str())
            when (method) {
                "agent.folders" -> Decode.parse("""{"root":"home/Studio/notes","name":"notes","parent":"home/Studio","git":{"repository":"notes","branches":[{"name":"topic","remote":true}]},"folders":[]}""")
                "agent.start" -> {
                    assertEquals("topic", p["worktree"]["base"].str())
                    assertNull(p["prompt"])
                    Decode.parse("""{"session":"c1"}""")
                }
                else -> error(method)
            }
        }) { "shown $it" }
        val list = calls.folders("Studio", "home/Studio/notes")
        assertEquals("shown topic", list.branches.single().title)
        assertEquals("c1", calls.startWorktree(StartRequest("agent", "Studio", list.here.root, worktree = Worktree(list.branches.single().id))))
    }

    @Test fun plansAreReadWithAndWithoutTheLastKnownOnes() = runBlocking {
        val weekly = """{"source":"codex","computer":"Studio","plan":"pro","window":"weekly","usedPercent":46,"resetsAt":9000,"readAt":5000}"""
        suspend fun read(rest: String) = EngineCalls({ method, _ ->
            assertEquals("usage.plans", method)
            Decode.parse("""{"readings":[$weekly]$rest}""")
        }) { it }.plans(null)
        val now = PlanAmount("codex", "pro", "weekly", 46.0, 9000, 5000)
        // An environment from before the two fields tells neither.
        assertEquals(PlansRead(listOf(now)), read(""))
        val over = """{"source":"codex","computer":"Studio","plan":"pro","window":"five_hour","usedPercent":80,"resetsAt":6000,"readAt":5000}"""
        assertEquals(PlansRead(listOf(now), listOf(PlanAmount("codex", "pro", "five_hour", 80.0, 6000, 5000)), listOf("antigravity")),
            read(""","last":[$over],"unread":["antigravity"]"""))
        assertEquals(PlansRead(listOf(now), waits = listOf(PlanWait("claude-code", "Studio", "not-opened"), PlanWait("opencode", "Studio", "slow", 9000))),
            read(""","waits":[{"source":"claude-code","computer":"Studio","why":"not-opened"},{"source":"opencode","computer":"Studio","why":"slow","nextAt":9000}]"""))
    }

    @Test fun onlyThePersonsOpeningOfThePlansIsSaid() = runBlocking {
        val asked = mutableListOf<String>()
        val calls = EngineCalls({ _, params -> asked += params.toString(); Decode.parse("""{"readings":[]}""") }) { it }
        calls.plans("Studio", opened = true)
        calls.plans(null)
        assertEquals(listOf("""{"computer":"Studio","opened":true}""", "{}"), asked)
    }

    @Test fun aModelsUsualSpeedIsRead() = runBlocking {
        val calls = EngineCalls({ _, _ -> Decode.parse("""{"groups":[{"key":"a/b","inputTokens":5,"outputTokens":2,"speed":{"tokensPerSecond":62.3,"firstWordMs":1430,"answers":120}},{"key":"a/c","inputTokens":1,"outputTokens":1,"speed":{"firstWordMs":900,"answers":1}},{"key":"a/d","inputTokens":1,"outputTokens":1}]}""") }) { it }
        assertEquals(listOf(AnswerSpeed(62.3, 1430, 120), AnswerSpeed(null, 900, 1), null), calls.usage(null, 0, 9, "model").map { it.speed })
    }

    @Test fun theReportedPartOfACostIsRead() = runBlocking {
        val calls = EngineCalls({ _, _ -> Decode.parse("""{"groups":[{"key":"a","inputTokens":5,"outputTokens":2,"costUsd":0.5,"reportedUsd":0.2},{"key":"b","inputTokens":1,"outputTokens":1,"costUsd":0.1},{"key":"c","inputTokens":1,"outputTokens":1,"inPlan":true}]}""") }) { it }
        assertEquals(listOf(0.2, null, null), calls.usage(null, 0, 9, "source").map { it.reported })
        assertEquals(listOf(false, false, true), calls.usage(null, 0, 9, "source").map { it.inPlan })
    }

    @Test fun usageIsAskedForOneBotOnlyWhereOneIsNamed() = runBlocking {
        val asked = mutableListOf<String>()
        val calls = EngineCalls({ method, params ->
            assertEquals("usage.summary", method)
            asked += params.toString()
            Decode.parse("""{"groups":[{"key":"own","inputTokens":5,"outputTokens":2}]}""")
        }) { it }
        assertEquals(listOf(TokenAmount("own", 5, 2, null)), calls.usage(null, 0, 9, "kind", "alpha"))
        calls.usage(null, 0, 9, "kind", session = "b_alpha")
        calls.usage(null, 0, 9, "computer")
        assertEquals(listOf("""{"from":0,"to":9,"groupBy":"kind","bot":"alpha"}""", """{"from":0,"to":9,"groupBy":"kind","session":"b_alpha"}""", """{"from":0,"to":9,"groupBy":"computer"}"""), asked)
    }
}
