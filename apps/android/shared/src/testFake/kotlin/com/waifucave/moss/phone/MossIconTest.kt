package com.waifucave.moss.phone

import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.VectorPath
import com.waifucave.moss.phone.ui.MossIcon
import com.waifucave.moss.phone.ui.MossToolData
import com.waifucave.moss.phone.ui.toolIcon
import com.waifucave.moss.phone.ui.toolPose
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MossIconTest {
    @Test fun toolSetsUseTheSameDrawingForHostAndBridgedNames() {
        for (name in listOf("Read", "mcp__Read", "edit", "Bash", "git status"))
            assertEquals(name, MossIcon.Terminal, toolIcon(name))
        for (name in listOf("Browser", "mcp__moss__Browser", "mcp__moss__computer_v2__script", "mcp__opensky__click"))
            assertEquals(name, MossIcon.ComputerUse, toolIcon(name))
        assertEquals(MossIcon.Attach, toolIcon("attach_environment"))
        assertEquals(MossIcon.Attach, toolIcon("mcp__moss_core__transfer_files"))
        assertEquals(MossIcon.ComputerUse, toolIcon("mcp__moss__browser__browser"))
        assertEquals(MossIcon.Mochi, toolIcon("mochi_export_movie"))
        assertEquals(MossIcon.Preview, toolIcon("Simulator"))
        assertEquals(MossIcon.Preview, toolIcon("PreviewScreenshot"))
        assertEquals(MossIcon.Worktree, toolIcon("EnterWorktree"))
        assertEquals(MossIcon.ImageCreate, toolIcon("mcp__pictures__GenerateImage"))
        assertEquals(MossIcon.Plugin, toolIcon("mcp__notes__Read"))
    }

    @Test fun pointerMovesHomeAndTerminalScrollsToTheNextPrompt() {
        assertEquals(0f, toolPose(MossToolData.terminal, 250f).y, 0f)
        assertEquals(-12f, toolPose(MossToolData.terminal, 700f).y, .001f)
        assertEquals(-MossToolData.TERMINAL_ADVANCE, toolPose(MossToolData.terminal, 1150f).y, 0f)
        assertEquals(MossToolData.TERMINAL_DURATION.toFloat(), MossToolData.terminal.last().ms, 0f)
        assertEquals(3, MossToolData.terminalRows.size)
        for (line in MossToolData.terminalRows) {
            assertEquals(0f, line.fraction(line.start), 0f)
            assertEquals(.5f, line.fraction((line.start + line.full) / 2f), 0f)
            assertEquals(1f, line.fraction(line.full), 0f)
            assertEquals(0f, line.fraction(line.end), 0f)
        }
        assertTrue(toolPose(MossToolData.pointer, 700f).x < -2f)
        assertEquals(0f, toolPose(MossToolData.pointer, MossToolData.POINTER_DURATION.toFloat()).y, 0f)
    }

    @Test fun everyVectorUsesTheKitPathAndStroke() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "packages/plugin-sdk/src/ui/icons/icons.json") }.first { it.isFile }
        val source = JSONObject(file.readText())
        val drawings = source.getJSONObject("paths")
        assertEquals(drawings.keys().asSequence().toSet(), MossIcon.entries.map { it.id }.toSet())
        for (icon in MossIcon.entries) {
            assertEquals(icon.id, drawings.getString(icon.id), icon.pathData)
            val image = icon.vector
            assertSame(image, icon.vector)
            assertEquals(icon.id, image.defaultWidth, image.defaultHeight)
            assertEquals(icon.id, source.getDouble("grid").toFloat(), image.viewportWidth, 0f)
            assertEquals(icon.id, image.viewportWidth, image.viewportHeight, 0f)
            val path = image.root[0] as VectorPath
            assertTrue(icon.id, path.pathData.isNotEmpty())
            assertEquals(icon.id, source.getDouble("stroke").toFloat(), path.strokeLineWidth, 0f)
            assertEquals(icon.id, StrokeCap.Round, path.strokeLineCap)
            assertEquals(icon.id, StrokeJoin.Round, path.strokeLineJoin)
        }
    }
}
