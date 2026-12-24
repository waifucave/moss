#if DEBUG
import Foundation

extension SampleData {
    /// What the sample session's agent takes after a `/`.
    static let boxCommands: [MessageBox.Command] = [
        .init(name: "release-notes", description: "Write the notes for the next release from what changed", kind: "skill"),
        .init(name: "tidy-tests", description: "Put the tests of a folder in order", hint: "which folder", kind: "skill"),
        .init(name: "init", description: "Look at the project and write down how to work in it"),
        .init(name: "review", description: "Look the changes over for mistakes", hint: "what to look at"),
    ]
    /// Two messages that wait for the running turn's end in the session c1.
    static let boxWaiting: [MessageBox.Waiting] = [
        .init(seq: 901, text: "Then run the whole file once more"),
        .init(seq: 902, text: "Put the two pictures in the description when it passes [Image #1] [Image #2]", images: 2),
    ]
}
#endif
