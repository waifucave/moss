package com.waifucave.moss.phone.demo

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import com.waifucave.moss.phone.ui.phoneText

/** Whether the demo is open. The first screen has the way in only where one of these stands. */
class DemoDoor {
    var open by mutableStateOf(false)
}

val LocalDemoDoor = staticCompositionLocalOf<DemoDoor?> { null }

/** "Try a demo", small, at the foot of the first screen: below everything on it and never over it. */
@Composable
internal fun DemoLink() {
    val door = LocalDemoDoor.current ?: return
    Box(Modifier.testTag("try-demo").heightIn(min = 48.dp).clickable(role = Role.Button) { door.open = true }.padding(horizontal = 24.dp), contentAlignment = Alignment.Center) {
        Text(phoneText("Try a demo"), style = MossType.footnote.copy(textDecoration = TextDecoration.Underline), color = MossTheme.colors.secondary, textAlign = TextAlign.Center)
    }
}
