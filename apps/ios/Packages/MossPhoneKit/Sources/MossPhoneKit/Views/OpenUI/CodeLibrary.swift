import SwiftUI
import OpenUI
import OpenUILang

// Only full-width coding sessions use this library. Keep the original form
// union and the original parser intact for old replies in bot transcripts.
enum CodeLibrary {
    static let wide = ["Reservation", "Clock", "Exchange", "Stock", "Weather", "Scoreboard", "Tracking", "Places", "Route", "Offers", "Gallery", "Entity", "Pronounce", "Video", "Plot", "Breakdown", "Equation", "Grapher", "Quiz", "Deck", "Flow", "Trajectory", "Badge", "Help", "Checklist", "Copy", "Draft", "Explorer", "DataTable"]
    static let components: [any OpenUIComponentType.Type] = [
        VACard.self, VACardHeader.self, VATextContent.self, VACallout.self,
        VAStat.self, VASeparator.self, VAStack.self, VAList.self,
        VAListItem.self, VATable.self, VABarChart.self, VALineChart.self,
        VASeries.self, VAButton.self, VAButtons.self, CWForm.self,
        CWFormControl.self, VAInput.self, VATextArea.self, VASelect.self,
        VARadioGroup.self, VACheckBoxGroup.self, VAOption.self, VASlider.self,
        CWReservation.self, CWClock.self, CWExchange.self, CWStock.self,
        CWWeather.self, CWScoreboard.self, CWTracking.self, CWPlaces.self,
        CWRoute.self, CWOffers.self, CWGallery.self, CWEntity.self,
        CWPronounce.self, CWVideo.self, CWPlot.self, CWBreakdown.self,
        CWEquation.self, CWGrapher.self, CWQuiz.self, CWDeck.self,
        CWFlow.self, CWTrajectory.self, CWSegments.self, CWToggle.self,
        CWDatePicker.self, CWSuggest.self, CWBadge.self, CWHelp.self,
        CWChecklist.self, CWCopy.self, CWDraft.self, CWExplorer.self,
        CWDataTable.self, CWPin.self, CWReading.self, CWPicture.self,
        CWPoint.self, CWSlice.self, CWQuestion.self, CWFlashcard.self,
        CWStep.self, CWItem.self,
    ]
    static let library = OpenUILibrary(root: VACard.self, components: components)
    static let parser = try? OpenUILang.Library(json: LangText(library.specJSON))
}

@OpenUIName("Pin")
@OpenUIModel
struct CWPin {
    var title: String
    var latitude: Double
    var longitude: Double
    var detail: String?
    var url: String?
}

@OpenUIName("Reading")
@OpenUIModel
struct CWReading {
    var when: String
    var status: String
    var detail: String?
}

@OpenUIName("Picture")
@OpenUIModel
struct CWPicture {
    var file: String
    var alt: String
    var source: String?
}

@OpenUIName("Point")
@OpenUIModel
struct CWPoint {
    var x: Double
    var y: Double?
    var label: String?
}

@OpenUIName("Slice")
@OpenUIModel
struct CWSlice {
    var label: String
    var amount: Double?
}

@OpenUIName("Question")
@OpenUIModel
struct CWQuestion {
    var prompt: String
    var choices: [String]
    var answer: String
    var explanation: String?
    var hint: String?
}

@OpenUIName("Flashcard")
@OpenUIModel
struct CWFlashcard {
    var front: String
    var back: String
}

@OpenUIName("Step")
@OpenUIModel
struct CWStep {
    var title: String
    var detail: String
    var next: [String]?
}

@OpenUIName("Item")
@OpenUIModel
struct CWItem {
    var title: String
    var summary: String
    var detail: String?
    var group: String?
    var url: String?
}
