package com.waifucave.moss.phone.ui.openui

import com.openui.compose.OpenUIGroup
import com.openui.compose.OpenUILibrary
import com.openui.lang.OpenUIErrorCode
import com.openui.lang.OpenUIError

// The library OpenUI's renderer draws a reply's blocks with: the desktop catalogue's components (catalog.ts's COMPONENTS, in
// its order), its root and its three groups. The engine builds a bot's prompt from the desktop's catalogue; the phone only
// parses and draws, so the two must agree name for name (VisualSpecTest holds them to
// plugins/moss/plugins/conversation/openui-spec.json).
object VisualLibrary {
    /** The fence tag of a block the phone draws (OpenUI's own; the desktop's FENCE_TAG). */
    const val FENCE_TAG = "openui-lang"

    /** The most source one block may hold (UTF-16 units, the desktop's MAX_BLOCK): a longer block shows as its code, and the parser never runs on it. */
    const val MAX_BLOCK = 65_536

    /** The library, built once. */
    val library: OpenUILibrary by lazy {
        OpenUILibrary(
            root = VaCardComponent,
            // catalog.ts's COMPONENTS, in its order.
            components = listOf(
                VaCardComponent, VaCardHeaderComponent, VaTextContentComponent, VaCalloutComponent, VaStatComponent, VaSeparatorComponent,
                VaStackComponent, VaListComponent, VaListItemComponent, VaTableComponent, VaBarChartComponent, VaLineChartComponent,
                VaSeriesModel, VaButtonComponent, VaButtonsComponent, VaFormComponent, VaFormControlComponent, VaInputComponent,
                VaTextAreaComponent, VaSelectComponent, VaRadioGroupComponent, VaCheckBoxGroupComponent, VaOptionModel, VaSliderComponent,
            ),
            // catalog.ts's GROUPS.
            componentGroups = listOf(
                OpenUIGroup("Layout and text", listOf(
                    VaCardComponent, VaCardHeaderComponent, VaTextContentComponent, VaCalloutComponent, VaStatComponent, VaSeparatorComponent, VaStackComponent,
                )),
                OpenUIGroup("Lists, tables and charts", listOf(
                    VaListComponent, VaListItemComponent, VaTableComponent, VaBarChartComponent, VaLineChartComponent, VaSeriesModel,
                )),
                OpenUIGroup("Buttons and forms", listOf(
                    VaButtonComponent, VaButtonsComponent, VaFormComponent, VaFormControlComponent, VaInputComponent, VaTextAreaComponent,
                    VaSelectComponent, VaRadioGroupComponent, VaCheckBoxGroupComponent, VaOptionModel, VaSliderComponent,
                )),
            ),
        )
    }

    /** The errors that say a block is not a program this library can draw: no entry, a component it hasn't, a parse that failed. */
    private val UNDRAWABLE = setOf(OpenUIErrorCode.UnknownComponent, OpenUIErrorCode.ParseFailed, OpenUIErrorCode.ParseException, OpenUIErrorCode.NoRoot)

    /** The desktop's `drawable()` on what the renderer reported about a whole block. */
    fun drawable(errors: List<OpenUIError>): Boolean = errors.none { it.code in UNDRAWABLE }
}
