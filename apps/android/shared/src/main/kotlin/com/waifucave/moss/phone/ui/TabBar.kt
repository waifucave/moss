package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.border
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.SessionIcons
import com.waifucave.moss.phone.model.SessionMotion
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.vm.BarItem
import com.waifucave.moss.phone.vm.TabBarModel
import kotlinx.coroutines.delay

// MOSS Code's tab bar: A drawer row of pinned shortcuts, icons only, at most four sessions (TabBarModel.MAX_ITEMS); the selected one
// sits on Material's indicator (neutral). A tap switches to the session; a long press opens a menu.

/** The icon picker's selection pill (the bar's own selection is Material's indicator). */
private val PILL_WIDTH = 68.dp
private val PILL_HEIGHT = 44.dp

/** The icons' outlines, parsed once (the set is fixed). */
private val ICON_PATHS: Map<String, List<Path>> by lazy {
    SessionIcons.all.associate { d -> d.id to d.paths.map { PathParser().parsePathString(it).toPath() } }
}

/** The kit's stroke and round caps and joins. Hidden from TalkBack (the item names the session). */
@Composable
fun SessionIcon(id: String, size: Dp, color: Color, modifier: Modifier = Modifier) {
    val def = remember(id) { SessionIcons.def(id) }
    Canvas(modifier.size(size).clearAndSetSemantics {}) {
        val s = this.size.minDimension / MossIcon.GRID
        val stroke = Stroke(width = MossIcon.STROKE, cap = StrokeCap.Round, join = StrokeJoin.Round)
        scale(s, s, pivot = Offset.Zero) {
            ICON_PATHS[id]?.forEach { drawPath(it, color, style = stroke) }
            def?.circles?.forEach { drawCircle(color, radius = it.r.toFloat(), center = Offset(it.cx.toFloat(), it.cy.toFloat()), style = stroke) }
        }
    }
}

@Composable
fun TabBar(
    model: TabBarModel, selected: String?,
    onSelect: (SessionRow) -> Unit, onChangeIcon: (SessionRow) -> Unit, onEdit: () -> Unit,
) {
    val items = model.items
    if (items.isEmpty()) return
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth().testTag("tab-bar")) {
        model.errorLine?.let { line ->
            Text(line, style = MossType.footnote, color = c.secondary, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("bar-error"),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            LaunchedEffect(line) { delay(4_000); model.dismissError(line) }
        }
        Row(Modifier.fillMaxWidth().selectableGroup().padding(horizontal = 8.dp)) {
            items.forEach { item -> BarItemView(item, item.id == selected, model, onSelect, onChangeIcon, onEdit) }
        }
    }
}

@Composable
private fun RowScope.BarItemView(
    item: BarItem, selected: Boolean, model: TabBarModel,
    onSelect: (SessionRow) -> Unit, onChangeIcon: (SessionRow) -> Unit, onEdit: () -> Unit,
) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    val canLeft = model.canMove(item.id, -1)
    val canRight = model.canMove(item.id, 1)
    // The same choices as the menu, for TalkBack's actions list (a long press is hard to make with it).
    val actions = buildList {
        add(CustomAccessibilityAction(phoneText("Change icon")) { onChangeIcon(item.row); true })
        if (canLeft) add(CustomAccessibilityAction(phoneText("Move left")) { model.move(item.id, -1); true })
        if (canRight) add(CustomAccessibilityAction(phoneText("Move right")) { model.move(item.id, 1); true })
        add(CustomAccessibilityAction(phoneText("Remove from bar")) { model.remove(item.id); true })
        add(CustomAccessibilityAction(phoneText("Edit bar")) { onEdit(); true })
    }
    Box(Modifier.weight(1f).height(48.dp)
        .combinedClickable(role = Role.Tab, onClick = { onSelect(item.row) }, onLongClick = { menu = true })
        .semantics {
            this.selected = selected
            contentDescription = item.label
            if (item.needsYou) stateDescription = phoneText("Needs you")
            customActions = actions
        }.testTag("bar-item-${item.id}"), contentAlignment = Alignment.Center) {
        if (selected) Box(Modifier.widthIn(max = PILL_WIDTH).fillMaxWidth().height(PILL_HEIGHT).background(c.barPill, CircleShape))
            Box(contentAlignment = Alignment.Center) {
                SessionIcon(item.icon, 26.dp, if (selected) c.text else c.secondary)
                if (item.needsYou) {
                    // The session needs the person: one small neutral dot, nothing else.
                    Box(Modifier.offset(14.dp, (-11).dp).size(9.dp).border(1.5.dp, if (selected) c.barPill else c.background, CircleShape).padding(1.5.dp).background(c.text, CircleShape))
                }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text(phoneText("Change icon")) }, onClick = { menu = false; onChangeIcon(item.row) })
                    if (canLeft) DropdownMenuItem({ Text(phoneText("Move left")) }, onClick = { menu = false; model.move(item.id, -1) })
                    if (canRight) DropdownMenuItem({ Text(phoneText("Move right")) }, onClick = { menu = false; model.move(item.id, 1) })
                    DropdownMenuItem({ Text(phoneText("Remove from bar")) }, onClick = { menu = false; model.remove(item.id) })
                    HorizontalDivider()
                    DropdownMenuItem({ Text(phoneText("Edit bar…")) }, onClick = { menu = false; onEdit() })
                }
            }
    }
}

// Icon picker

/** The set, as a grid; the session's current icon sits on the same pill as the bar's selected item. A pick applies at once. */
@Composable
fun IconPickerSheet(row: SessionRow, current: String, onPick: (String) -> Unit, onDefault: () -> Unit, onDone: () -> Unit) {
    val c = MossTheme.colors
    ModalBottomSheet(onDismissRequest = onDone, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        IconPickerContent(row, current, onPick, onDefault, onDone)
    }
}

/** What the picker sheet holds (the tests draw it without the sheet). */
@Composable
fun IconPickerContent(row: SessionRow, current: String, onPick: (String) -> Unit, onDefault: () -> Unit, onDone: () -> Unit) {
    val c = MossTheme.colors
    run {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp).testTag("icon-picker")) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                NameText(row.title ?: phoneText("Choose an icon"), MossType.title, c.text,
                    Modifier.weight(1f).semantics { heading() }.testTag("name"))
                TextButton(onClick = onDone) { Text(phoneText("Done"), color = c.text) }
            }
            FlowRow(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.Center) {
                SessionIcons.ids.forEach { id ->
                    val on = id == current
                    Box(
                        Modifier.width(72.dp).height(56.dp).padding(horizontal = 2.dp)
                            .clickable(role = Role.Button) { onPick(id) }
                            .semantics { contentDescription = id; this.selected = on }
                            .testTag("icon-$id"),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (on) Box(Modifier.size(PILL_WIDTH, PILL_HEIGHT).background(c.barPill, CircleShape))
                        SessionIcon(id, 28.dp, if (on) c.text else c.secondary)
                    }
                }
            }
            Box(Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) {
                FilledTonalButton(onClick = onDefault) { Text(phoneText("Use the default icon"), color = c.text) }
            }
        }
    }
}

// Edit the bar

/**
 * The bar's items (up and down, remove) and, below, every other session of the person's computers to add: a search field on
 * top, sections by computer, the running ones first and then the newest. There can be hundreds of sessions, so the search is
 * what finds one; while it is used, the matches come first and the bar's own items wait out of the way.
 */
@Composable
fun BarEditorSheet(model: TabBarModel, initialQuery: String = "", onDone: () -> Unit) {
    val c = MossTheme.colors
    ModalBottomSheet(onDismissRequest = onDone, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        BarEditorContent(model, initialQuery, onDone)
    }
}

/** The search at the top of a sheet's list. */
@Composable
internal fun SheetSearch(query: String, prompt: String, tag: String, change: (String) -> Unit) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).background(c.softButton, CircleShape).padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(MossIcon.Search.vector, null, tint = c.secondary, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Box(Modifier.weight(1f)) {
            if (query.isEmpty()) Text(prompt, style = MossType.body, color = c.secondary, maxLines = 1)
            BasicTextField(query, change, singleLine = true, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text),
                modifier = Modifier.fillMaxWidth().testTag(tag).semantics { contentDescription = prompt })
        }
        if (query.isNotEmpty()) IconButton(onClick = { change("") }) { Icon(MossIcon.Close.vector, phoneText("Clear search"), tint = c.secondary) }
    }
}

/** What the Edit bar sheet holds (the tests draw it without the sheet). */
@Composable
fun BarEditorContent(model: TabBarModel, initialQuery: String = "", onDone: () -> Unit) {
    val c = MossTheme.colors
    var query by remember { mutableStateOf(initialQuery) }
    val barItems = model.items
    val searching = query.isNotBlank()
    val sections = model.pickerSections(query)
    run {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).testTag("bar-editor")) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(phoneText("Edit bar"), style = MossType.title, color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                TextButton(onClick = onDone) { Text(phoneText("Done"), color = c.text) }
            }
            SheetSearch(query, phoneText("Search sessions"), "bar-search") { query = it }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(bottom = 24.dp)) {
                if (!searching) {
                    item("on-bar") { GroupHeading(phoneText("On the bar"), Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
                    if (barItems.isEmpty()) item("nothing") { Text(phoneText("Nothing on the bar."), style = MossType.line, color = c.secondary, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
                    items(barItems, key = { "bar-" + it.id }) { item -> BarEditRow(item, model) }
                    if (model.isFull) item("full") { Text(phoneText(TabBarModel.FULL_LINE), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) }
                }
                if (sections.isEmpty()) {
                    item("none") {
                        GroupHeading(phoneText("Add sessions"), Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp))
                        Text(if (searching) phoneText("No session matches.") else phoneText("Every session is on the bar."), style = MossType.line, color = c.secondary, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
                    }
                }
                for (section in sections) {
                    item("h-" + section.computer) { GroupHeading(phoneText("Add sessions · {0}", section.computer), Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp)) }
                    items(section.rows, key = { "add-" + it.id }) { row ->
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !model.isFull, role = Role.Button) { model.add(row.id) }
                                .semantics(mergeDescendants = true) { contentDescription = phoneText("Add {0}, {1}", row.title ?: row.untitled, row.computer) }
                                .testTag("bar-add-${row.id}")
                                .padding(horizontal = 20.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SessionIcon(model.shownIcon(row), 24.dp, c.secondary)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                NameText(row.title ?: row.untitled, MossType.line, c.text, Modifier.testTag("name"))
                                Text(barDetail(row, withState = true), style = MossType.footnote, color = c.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Icon(MossIcon.PlusCircle.vector, null, tint = if (model.isFull) c.tertiary else c.text)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BarEditRow(item: BarItem, model: TabBarModel) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp).testTag("bar-row-${item.id}"), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).padding(vertical = 8.dp).semantics(mergeDescendants = true) { contentDescription = item.label }, verticalAlignment = Alignment.CenterVertically) {
            SessionIcon(item.icon, 24.dp, c.text)
            Spacer(Modifier.width(12.dp))
            Column {
                NameText(item.row.title ?: item.row.untitled, MossType.line, c.text, Modifier.testTag("name"))
                Text(barDetail(item.row), style = MossType.footnote, color = c.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        IconButton(onClick = { model.move(item.id, -1) }, enabled = model.canMove(item.id, -1)) { Icon(MossIcon.ArrowUp.vector, phoneText("Move {0} up", item.row.title ?: item.row.untitled)) }
        IconButton(onClick = { model.move(item.id, 1) }, enabled = model.canMove(item.id, 1)) { Icon(MossIcon.ArrowDown.vector, phoneText("Move {0} down", item.row.title ?: item.row.untitled)) }
        IconButton(onClick = { model.remove(item.id) }) { Icon(MossIcon.MinusCircle.vector, phoneText("Remove {0} from the bar", item.row.title ?: item.row.untitled)) }
    }
}

/** The line under a session's title in the editor: where it runs, its folder and branch (and "Running" when it is). */
fun barDetail(row: SessionRow, withState: Boolean = false): String {
    val parts = ArrayList<String>()
    if (withState && row.motion == SessionMotion.running) parts += phoneText("Running")
    if (row.place.isNotEmpty()) parts += row.place
    row.branch?.let { parts += it }
    if (!withState || parts.isEmpty()) parts.add(0, row.computer)
    return parts.joinToString(" · ")
}
