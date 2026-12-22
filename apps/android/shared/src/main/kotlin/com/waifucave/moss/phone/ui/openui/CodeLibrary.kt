package com.waifucave.moss.phone.ui.openui

import com.openui.annotations.OpenUIModel
import com.openui.annotations.OpenUIName
import com.openui.compose.OpenUILibrary

internal object CodeLibrary {
    val wide = listOf("Reservation", "Clock", "Exchange", "Stock", "Weather", "Scoreboard", "Tracking", "Places", "Route", "Offers", "Gallery", "Entity", "Pronounce", "Video", "Plot", "Breakdown", "Equation", "Grapher", "Quiz", "Deck", "Flow", "Trajectory", "Badge", "Help", "Checklist", "Copy", "Draft", "Explorer", "DataTable")
    val library by lazy {
        OpenUILibrary(root = VaCardComponent, components = listOf(
            VaCardComponent, VaCardHeaderComponent, VaTextContentComponent,
            VaCalloutComponent, VaStatComponent, VaSeparatorComponent,
            VaStackComponent, VaListComponent, VaListItemComponent,
            VaTableComponent, VaBarChartComponent, VaLineChartComponent,
            VaSeriesModel, VaButtonComponent, VaButtonsComponent,
            VaFormComponent, VaFormControlComponent, VaInputComponent,
            VaTextAreaComponent, VaSelectComponent, VaRadioGroupComponent,
            VaCheckBoxGroupComponent, VaOptionModel, VaSliderComponent,
            CwReservationComponent, CwClockComponent, CwExchangeComponent,
            CwStockComponent, CwWeatherComponent, CwScoreboardComponent,
            CwTrackingComponent, CwPlacesComponent, CwRouteComponent,
            CwOffersComponent, CwGalleryComponent, CwEntityComponent,
            CwPronounceComponent, CwVideoComponent, CwPlotComponent,
            CwBreakdownComponent, CwEquationComponent, CwGrapherComponent,
            CwQuizComponent, CwDeckComponent, CwFlowComponent,
            CwTrajectoryComponent, CwSegmentsComponent, CwToggleComponent,
            CwDatePickerComponent, CwSuggestComponent, CwBadgeComponent,
            CwHelpComponent, CwChecklistComponent, CwCopyComponent,
            CwDraftComponent, CwExplorerComponent, CwDataTableComponent,
            CwPinModel, CwReadingModel, CwPictureModel,
            CwPointModel, CwSliceModel, CwQuestionModel,
            CwFlashcardModel, CwStepModel, CwItemModel,
        ))
    }
}

@OpenUIName("Pin")
@OpenUIModel
data class CwPin(
    val title: String,
    val latitude: Double,
    val longitude: Double,
    val detail: String? = null,
    val url: String? = null,
)

@OpenUIName("Reading")
@OpenUIModel
data class CwReading(
    @OpenUIName("when") val timestamp: String,
    val status: String,
    val detail: String? = null,
)

@OpenUIName("Picture")
@OpenUIModel
data class CwPicture(
    val file: String,
    val alt: String,
    val source: String? = null,
)

@OpenUIName("Point")
@OpenUIModel
data class CwPoint(
    val x: Double,
    val y: Double? = null,
    val label: String? = null,
)

@OpenUIName("Slice")
@OpenUIModel
data class CwSlice(
    val label: String,
    val amount: Double? = null,
)

@OpenUIName("Question")
@OpenUIModel
data class CwQuestion(
    val prompt: String,
    val choices: List<String>,
    val answer: String,
    val explanation: String? = null,
    val hint: String? = null,
)

@OpenUIName("Flashcard")
@OpenUIModel
data class CwFlashcard(
    val front: String,
    val back: String,
)

@OpenUIName("Step")
@OpenUIModel
data class CwStep(
    val title: String,
    val detail: String,
    val next: List<String>? = null,
)

@OpenUIName("Item")
@OpenUIModel
data class CwItem(
    val title: String,
    val summary: String,
    val detail: String? = null,
    val group: String? = null,
    val url: String? = null,
)
