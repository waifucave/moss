package com.waifucave.moss.phone.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.waifucave.moss.phone.model.AnswerReport
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.PhoneRelease
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Opens the report on an answer; none where no address is decided. */
internal val LocalReportAnswer = staticCompositionLocalOf<((String) -> Unit)?> { null }

@Composable
internal fun ReportsAnswers(app: PhoneApp, address: String = PhoneRelease.reportAddress, content: @Composable () -> Unit) {
    val to = AnswerReport.address(address) ?: return content()
    var answer by remember { mutableStateOf<String?>(null) }
    val open = remember { { words: String -> answer = words } }
    CompositionLocalProvider(LocalReportAnswer provides open, content = content)
    answer?.let { ReportAnswerSheet(app, to, it) { answer = null } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReportAnswerSheet(app: PhoneApp, to: String, answer: String, send: suspend (AnswerReport) -> Boolean = { withContext(Dispatchers.IO) { it.post(to) } }, close: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var words by remember { mutableStateOf("") }
    /** Null: being written; then whether it was taken. */
    var sent by remember { mutableStateOf<Boolean?>(null) }
    var sending by remember { mutableStateOf(false) }
    fun report() {
        val report = AnswerReport(if (app == PhoneApp.moss) "MOSS" else "MOSS Code", appVersion(context), answer, words)
        if (to.startsWith("mailto:")) {
            val mail = Intent(Intent.ACTION_SENDTO, Uri.parse(to)).putExtra(Intent.EXTRA_SUBJECT, "${report.app} ${report.version}").putExtra(Intent.EXTRA_TEXT, words + "\n\n" + answer.take(4000))
            if (runCatching { context.startActivity(mail) }.isSuccess) close() else sent = false
            return
        }
        sending = true
        scope.launch { sent = send(report); sending = false }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        SheetOverFaces()
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 24.dp).testTag("report-answer")) {
            Text(phoneText(AnswerReport.TITLE), style = MossType.title.copy(fontSize = 20.sp, lineHeight = 26.sp), color = c.text, modifier = Modifier.semantics { heading() })
            Spacer(Modifier.height(16.dp))
            if (sent == true) {
                Text(phoneText("Your report was sent."), Modifier.testTag("report-sent").semantics { liveRegion = LiveRegionMode.Polite }, style = MossType.body, color = c.text)
                Spacer(Modifier.height(16.dp))
                Button(onClick = close, modifier = Modifier.fillMaxWidth()) { Text(phoneText("Done")) }
                return@Column
            }
            FadingText(answer.take(600), MossType.footnote, c.secondary, Modifier.fillMaxWidth(), maxLines = 5)
            Spacer(Modifier.height(16.dp))
            OutlinedTextField(words, { words = it }, label = { Text(phoneText("What is wrong with it?")) }, minLines = 3, maxLines = 8,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth().testTag("report-words"),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text))
            Text(phoneText("This answer and your words go to {0}.", AnswerReport.said(to)), Modifier.padding(start = 4.dp, top = 8.dp), style = MossType.footnote, color = c.secondary)
            if (sent == false) Text(phoneText("Your report couldn’t be sent. Try again."), Modifier.padding(start = 4.dp, top = 8.dp).testTag("report-failed").semantics { liveRegion = LiveRegionMode.Polite },
                style = MossType.footnote, color = c.text)
            Spacer(Modifier.height(16.dp))
            Button(onClick = ::report, enabled = !sending, modifier = Modifier.fillMaxWidth().testTag("report-send")) { Text(phoneText("Send report")) }
        }
    }
}
