"""Examples of app words and data at the boundary of the native label check."""
import json
import re
import unittest
from generate import check_keys, control_problems, formats, source


class Controls(unittest.TestCase):
    def test_paired_devices_are_environments_in_phone_labels(self):
        labels = json.loads(source.read_text(encoding='utf-8'))
        # What an environment with an older MOSS says of itself: known here so that it can be translated.
        older = {'this computer is locked or showing a Windows security prompt; the view comes back when it closes',
                 'waiting for someone at the computer to allow it',
                 # Computer use in a bot's thinking line, by this one wording (the desktop apps' env-words tests name it too).
                 'Using the computer'}
        self.assertLessEqual(older, set(labels))
        self.assertEqual([s for s in labels if s not in older and re.search(r'\bcomputers?\b(?![- ]use\b)', s, re.I)], [])

    table = {'Save': '保存', 'Open {0}': '{0}を開く'}

    def test_missing_language_or_sentence_is_reported_by_name(self):
        with self.assertRaisesRegex(ValueError, 'missing.*ja'):
            check_keys('Android', ['en', 'ja'], ['en'])
        with self.assertRaisesRegex(ValueError, 'ja: missing.*Save'):
            check_keys('ja', self.table, {'Open {0}': '{0}を開く'})

    def test_swiftui_looks_up_a_literal_but_a_custom_title_needs_the_reader(self):
        for source in ['Text("Save")', r'Button("Open \(item.name)") { open() }',
                       'FormHeader(phoneText("Save"))', 'Text(file.name)']:
            self.assertEqual(control_problems('View.swift', source, self.table), [])
        for source in ['FormHeader("Save")', 'Text(verbatim: "Save")', 'Button("New action") {}',
                       r'.accessibilityLabel("Read \(row.id)")', 'Text(on ? "First" : "Second")',
                       'PageSearch(words: $words, prompt: "Search here")']:
            self.assertTrue(control_problems('View.swift', source, self.table), source)

    def test_compose_uses_the_reader_for_titles_and_accessibility(self):
        for source in ['Text("Save")', 'Text("Open $name")', 'Text(if (ok) "Save" else "Stop")',
                       'RoundButton(icon, "Open") {}', 'contentDescription = if (ok) "Save" else "Stop"', 'contentDescription = "Show details"',
                       'Text(phoneText("New words"))']:
            self.assertTrue(control_problems('View.kt', source, self.table), source)
        for source in ['Text(phoneText("Save"))', 'Text(phoneText("Open {0}", name))',
                       'Modifier.testTag("Open")', 'Text(message.text)', 'send("Show me that page again.")']:
            self.assertEqual(control_problems('View.kt', source, self.table), [])

    def test_a_missing_argument_cannot_enter_the_generated_tables(self):
        with self.assertRaises(ValueError):
            list(formats('From {0} to {1}', '{0}から'))


if __name__ == '__main__':
    unittest.main()
