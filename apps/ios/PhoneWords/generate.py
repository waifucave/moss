"""Build the two apps' native SwiftUI tables from the same words Android ships.

Run python3 apps/ios/PhoneWords/generate.py after editing locales/ja.json.
The English sentence is the key. Only numbers in braces are substitutions.
"""
import argparse
import itertools
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET

apps = Path(__file__).resolve().parents[2]
source = apps / 'android/shared/src/main/assets/locales/ja.json'
words = apps / 'ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/Words'
slot = re.compile(r'\{(\d+)\}')
settings = apps.parent / 'plugins/moss/plugins/settings/locales'


def check_keys(lang, expected, actual):
    expected, actual = set(expected), set(actual)
    missing, extra = expected - actual, actual - expected
    if missing or extra:
        raise ValueError(f'{lang}: missing {sorted(missing)}, unexpected {sorted(extra)}')


def check_languages(table):
    # A name in the desktop chooser isn't a shipped translation. Count the
    # actual window and Settings tables, including Code's built-in English.
    languages = {'en'} | {p.stem for folder in (settings, apps / 'moss/src/window/locales',
                                                apps / 'desktop/src/main/ui/locales')
                          for p in folder.glob('*.json')}
    config = ET.parse(apps / 'android/shared/src/main/res/xml/phone_locales.xml')
    check_keys('Android per-app languages', languages,
               [item.attrib['{http://schemas.android.com/apk/res/android}name'] for item in config.findall('locale')])
    check_keys('iOS localizations', languages, [p.stem for p in words.glob('*.lproj')])
    check_keys('Android tables', languages - {'en'}, [p.stem for p in source.parent.glob('*.json')])
    english = (words / 'en.lproj/Localizable.strings').read_text(encoding='utf-8')
    keys = [json.JSONDecoder().raw_decode(row)[0] for row in english.splitlines() if row.startswith('"')]
    check_keys('English and shared phone words', keys, (name for key in table for name, _ in formats(key, key)))


def desktop_sentences(table, check):
    """Reuse complete, unambiguous sentences. A short label can mean different things in different views."""
    shared = {}
    for folder in (apps / 'moss/src/window/locales', apps.parent / 'packages/plugin-sdk/src/ui/locales',
                   *sorted(settings.parents[1].glob('*/locales'))):
        en, ja = [json.loads((folder / f'{lang}.json').read_text(encoding='utf-8'))['strings']
                  for lang in ('en', 'ja')]
        for key, text in en.items():
            if not isinstance(text, str) or '{' in text or not isinstance(ja[key], str):
                continue
            if key.startswith('moss.settings.bedrock.') or (text in table and text.endswith(('.', '!', '?'))):
                shared.setdefault(text, set()).add(ja[key])
    for text, translations in shared.items():
        if len(translations) == 1 and table.get(text) not in translations:
            if check:
                raise ValueError(f'Run PhoneWords/generate.py to sync {text!r} from desktop')
            table[text] = next(iter(translations))


# SwiftUI localizes a literal in its native APIs. A plain String argument to a
# custom view (or to Compose) needs phoneText, even if another view has a key.
native_calls = {
    'Text', 'Label', 'Toggle', 'Picker', 'TextField', 'SecureField', 'Button', 'ProgressView',
    'Section', 'GroupBox', 'navigationTitle', 'accessibilityLabel', 'accessibilityHint',
    'accessibilityValue', 'Link', 'DisclosureGroup', 'Stepper', 'DatePicker', 'LabeledContent',
    'ContentUnavailableView', 'confirmationDialog', 'alert', 'Menu', 'NavigationLink',
}
custom_calls = {
    'FormHeader', 'FadingText', 'NameText', 'FadingMenuTrigger', 'FadingDetailRow', 'PageRow',
    'PlacePage', 'EmptyLine', 'SheetRow', 'CodeNote', 'SettingsLabeledRow', 'SettingsSectionHeader',
    'CustomAccessibilityAction', 'SectionTitle', 'EmptyPage', 'WorkHeading', 'TabLink', 'PressRow',
}
calls = '|'.join(sorted(native_calls | custom_calls | {'phoneText'}))
start = re.compile(
    r'\b(?P<call>' + calls + r')\(\s*(?P<verbatim>verbatim:\s*)?'
    r'|\b(?P<attr>contentDescription|stateDescription|onClickLabel|onLongClickLabel|accessibilityLabel|'
    r'accessibilityHint|prompt|placeholder|closeLabel|emptyText|tooltip)\s*[:=]\s*'
    r'|\b(?P<second>RoundButton|Icon|FootSearch)\([^,\n]{1,140},\s*'
)
# Product and file names, keyboard legends, input examples, a system acknowledgement and required attribution.
literal_examples = {'MOSS Code', 'MOSS', 'MOSS.md', 'Ctrl', 'OK', '~/Private', 'every 6h, or 0 8 * * 1-5', '© OpenStreetMap contributors'}
# System symbols are identifiers, not labels. The other two views are developer-only measurements.
excluded = {'KeyboardTrace.swift', 'FrameTimes.swift', 'MossIcon.kt', 'MossIcon.swift'}
# Nested view expressions inside a string are slots, not part of its English spelling.
swift_expr = r'[^()"\\\n]|"[^"\n]*"'
for _ in range(4):
    swift_expr = r'[^()"\\\n]|"[^"\n]*"|\((?:' + swift_expr + r')*\)'
swift_value = re.compile(r'\\\((?:' + swift_expr + r')+\)')
kotlin_value = re.compile(r'\$\{(?:[^{}"\n]|"[^"\n]*")+\}|\$[A-Za-z_]\w*')


def control_problems(name, text, table):
    """Check literal titles, including interpolations and both alternatives of a choice."""
    swift = name.endswith('.swift')
    var = swift_value if swift else kotlin_value
    quoted = re.compile(r'"((?:' + var.pattern + r'|\\.|[^"\\\n])*)"')
    failures = []
    for m in start.finditer(text):
        header = text[text.rfind('\n', 0, m.start()) + 1:m.start()]
        if '//' in header or header.lstrip().startswith(('*', '/*')):
            continue
        fn = m['call'] or m['attr'] or m['second']
        begin = m.end()
        # A placeholder closure creates its own Text. Scan that inner call.
        if text.startswith(('phoneText(', '{'), begin):
            continue
        candidate = quoted.match(text, begin)
        literals = [candidate] if candidate else []
        if not literals:
            # One line of a conditional only, never quoted routing keys on its left.
            end = text.find('\n', begin)
            line = text[begin:end if end >= 0 else None]
            cond = r' \? | : | \?\? ' if swift else r'^if\s*\([^"\n]*\)\s*| else | \?: '
            if swift and re.match(r'[^,)\n]* (?:\?|\?\?) ', line) or not swift and (line.startswith('if (') or re.match(r'[^,)\n]* \?: ', line)):
                for left in re.finditer(cond, line):
                    branch = quoted.match(text, begin + left.end())
                    if branch:
                        literals.append(branch)
        for literal in literals:
            indexes = itertools.count()
            key = var.sub(lambda _: '{' + str(next(indexes)) + '}', literal[1])
            key = key.replace(r'\"', '"').replace(r'\n', '\n')
            # Swift embeds nonbreaking spaces and attributed Text fragments without any literal words.
            key = key.replace(r'\u{00A0}', ' ')
            if key in literal_examples or not re.search(r'[^\W\d_]{2,}', key):
                continue
            custom = text[literal.end():].lstrip().startswith((', moss:', ', menu:'))
            automatic = swift and fn in native_calls and not m['verbatim'] and not custom
            if key in table and (automatic or fn == 'phoneText'):
                continue
            line = text.count('\n', 0, literal.start()) + 1
            failures.append(f'{name}:{line} {fn}({key!r})')
    return failures


def check_controls(table):
    problems = []
    android = apps / 'android/shared/src/main/kotlin/com/waifucave/moss/phone'
    for folder, suffix in ((words.parents[1] / 'Views', 'swift'), (android / 'ui', 'kt'), (android / 'browser', 'kt')):
        for path in folder.rglob('*.' + suffix):
            if path.name in excluded:
                continue
            problems.extend(control_problems(path.name, path.read_text(encoding='utf-8'), table))
    if problems:
        raise ValueError('Missing phone words or literal control labels\n' + '\n'.join(problems))


def unique(entries):
    result = dict(entries)
    if len(result) != len(entries):
        raise ValueError('Repeated English sentence')
    return result


def formats(english, translated):
    """SwiftUI infers a format key from each literal's String and Int arguments."""
    indices = sorted(int(i) for i in slot.findall(english))
    if indices != list(range(len(indices))) or indices != sorted(int(i) for i in slot.findall(translated)):
        raise ValueError(f'Check substitutions in {english!r}')
    yield english, translated
    if not indices:
        return
    for types in itertools.product(('@', 'lld'), repeat=len(indices)):
        def key(match):
            return '%' + types[int(match[1])]

        def value(match):
            i = int(match[1])
            return f'%{i+1}$' + types[i]

        yield slot.sub(key, english.replace('%', '%%')), slot.sub(value, translated.replace('%', '%%'))


def quote(text):
    return json.dumps(text, ensure_ascii=False)


def failure_catalogs(table, check):
    """Use the desktop's exact failure patterns in both native apps, with numbered slots."""
    sdk = apps.parent / 'packages/plugin-sdk/src/ui'
    catalog = json.loads((sdk / 'failure-codes.json').read_text(encoding='utf-8'), object_pairs_hook=unique)
    en, ja = [json.loads((sdk / f'locales/{lang}.json').read_text(encoding='utf-8'))['strings']
              for lang in ('en', 'ja')]

    def native(text):
        return text.replace('{provider}', '{0}').replace('{message}', '{1}')

    def pattern(name):
        key = 'moss.kit.failure.' + name
        english = native(en[key])
        if check and table.get(english) != native(ja[key]):
            raise ValueError(f'Shared phone translation differs from {key}')
        return quote(english)

    for name in ('provider', 'model', 'again', 'said'):
        pattern(name)
    for swift in (True, False):
        header = '// Generated by apps/ios/PhoneWords/generate.py from the shared failure codes and English table.'
        if swift:
            dest = words.parents[1] / 'FailureCatalog.swift'
            rows = [header, 'enum FailureCatalog {', '    static let patterns: [String: [String]] = [']
        else:
            dest = apps / 'android/shared/src/main/kotlin/com/waifucave/moss/phone/ui/FailureCatalog.kt'
            rows = [header, 'package com.waifucave.moss.phone.ui', '', 'internal object FailureCatalog {',
                    '    val patterns = mapOf(']
        for code, variants in catalog['codes'].items():
            values = ', '.join(pattern(name) for name in variants)
            rows.append(f'        "{code}": [{values}],' if swift else f'        "{code}" to listOf({values}),')
        common = ', '.join(pattern(name) for name in catalog['common'])
        rows += ['    ]', f'    static let common = [{common}]'] if swift else ['    )', f'    val common = listOf({common})']
        data = '\n'.join([*rows, '}', ''])
        if check:
            if dest.read_text(encoding='utf-8') != data:
                raise ValueError(f'Run PhoneWords/generate.py to update {dest.name}')
        else:
            dest.write_text(data, encoding='utf-8')


def notice_catalogs(table, check):
    """What a bot can't say itself, by its code, from the desktop's sentences. A name's slot is its place in the English sentence."""
    sdk = apps.parent / 'packages/plugin-sdk/src/ui'
    codes = json.loads((sdk / 'notice-codes.json').read_text(encoding='utf-8'), object_pairs_hook=unique)
    en, ja = [json.loads((sdk / f'locales/{lang}.json').read_text(encoding='utf-8'))['strings'] for lang in ('en', 'ja')]

    said_en, said_ja = [json.loads((sdk / f'said/{lang}.json').read_text(encoding='utf-8'))['strings'] for lang in ('en', 'ja')]
    en, ja = {**en, **said_en}, {**ja, **said_ja}

    def names_of(key):
        return list(dict.fromkeys(re.findall(r'\{(\w+)\}', en[key])))

    def sentence(part, of='notice.'):
        key = 'moss.kit.' + of + part
        names = names_of(key)
        english, translated = [re.sub(r'\{(\w+)\}', lambda m: '{%d}' % names.index(m[1]), text[key]) for text in (en, ja)]
        if check and table.get(english) != translated:
            raise ValueError(f'Shared phone translation differs from {key}')
        table[english] = translated
        return quote(english)

    sentence('tomorrow')
    rows = {code: ', '.join(map(sentence, parts)) for code, parts in codes.items()}
    # Every sentence the engine sends with its key: the names in the order of the slots.
    keys = [('notice.', part) for parts in codes.values() for part in parts]
    keys += [('said.', part) for part in json.loads((sdk / 'said/told.json').read_text(encoding='utf-8'))]
    # A push's own words, whole ones alone (a phone shows one thing in each).
    alerts = [k.removeprefix('moss.kit.alert.') for k in en if k.startswith('moss.kit.alert.') and '{' not in en[k]]
    keys += [('alert.', part) for part in alerts]
    keys += [('step.', k.removeprefix('moss.kit.step.')) for k in en if k.startswith('moss.kit.step.')]
    told = [(of + part, sentence(part, of), [quote(n) for n in names_of('moss.kit.' + of + part)]) for of, part in keys]
    header = '// Generated by apps/ios/PhoneWords/generate.py from the shared notice codes and English table.'
    swift = [header, 'enum NoticeCatalog {', '    static let patterns: [String: [String]] = [',
             *[f'        "{code}": [{row}],' for code, row in rows.items()], '    ]',
             '    static let told: [String: (String, [String])] = [', *[f'        "{key}": ({english}, [{", ".join(names)}]),' for key, english, names in told], '    ]', '}', '']
    # A card outside a conversation names its question in the title. Only whole
    # headings and known questions with one name can be read without the card.
    cards, translated = [json.loads((apps.parent / f'packages/app-release/src/locales/{lang}.json').read_text(encoding='utf-8'))['strings'] for lang in ('en', 'ja')]
    headings = {text: translated[key] for key, text in cards.items() if key.startswith('moss.card.') and
                (text.endswith('?') or text in ('Device removed', 'Main environment changed', 'Nothing was pressed', 'Press it at the Mac', 'Look at the Mac')) and len(text) <= 120 and '{' not in text}
    named = {text: translated[key] for key, text in cards.items() if key.startswith('moss.card.s.') and
             text.endswith('?') and text.count('{') == 1 and '{a}' in text and '{a}' in translated[key]}
    named['Allow {a}?'] = '{a}を許可しますか？'
    patterns = sorted(named, key=len, reverse=True)
    # The program that opens an iPhone's push has no other words with it.
    push = [header, 'enum AlertCatalog {', '    static let japanese: [String: String] = [',
            *[f'        "alert.{part}": {quote(ja["moss.kit.alert." + part])},' for part in alerts], '    ]',
            '    static let headings: [String: String] = [', *[f'        {quote(k)}: {quote(v)},' for k, v in headings.items()], '    ]',
            '    static let named: [(String, String, String)] = [',
            *[f'        ({quote(k.split("{a}")[0])}, {quote(k.split("{a}")[1])}, {quote(named[k])}),' for k in patterns], '    ]', '}', '']
    kotlin = [header, 'package com.waifucave.moss.phone.ui', '', 'internal object NoticeCatalog {', '    val patterns = mapOf(',
              *[f'        "{code}" to listOf({row}),' for code, row in rows.items()], '    )',
              '    val told = mapOf(', *[f'        "{key}" to Pair({english}, listOf<String>({", ".join(names)})),' for key, english, names in told], '    )',
              '    val headings = mapOf(', *[f'        {quote(k)} to {quote(v)},' for k, v in headings.items()], '    )',
              '    val named = listOf(', *[f'        Triple({quote(k.split("{a}")[0])}, {quote(k.split("{a}")[1])}, {quote(named[k])}),' for k in patterns], '    )', '}', '']
    for dest, data in ((words.parents[1] / 'NoticeCatalog.swift', swift),
                       (apps / 'ios/Packages/MossEngineCore/Sources/MossEngineCore/AlertCatalog.swift', push),
                       (apps / 'android/shared/src/main/kotlin/com/waifucave/moss/phone/ui/NoticeCatalog.kt', kotlin)):
        data = '\n'.join(data)
        # A dollar sign begins a value in a Kotlin string.
        if dest.suffix == '.kt':
            data = data.replace('$', '\\$')
        if not check:
            dest.write_text(data, encoding='utf-8')
        elif dest.read_text(encoding='utf-8') != data:
            raise ValueError(f'Run PhoneWords/generate.py to update {dest.name}')


def generate(check):
    table = json.loads(source.read_text(encoding='utf-8'), object_pairs_hook=unique)
    desktop_sentences(table, check)
    notice_catalogs(table, check)
    if not check:
        table = dict(sorted(table.items()))
        source.write_text(json.dumps(table, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    failure_catalogs(table, check)
    if check:
        check_languages(table)
        check_controls(table)
    for lang in ['en', *sorted(p.stem for p in source.parent.glob('*.json'))]:
        translations = table if lang == 'en' else json.loads(
            (source.parent / f'{lang}.json').read_text(encoding='utf-8'), object_pairs_hook=unique)
        check_keys(lang, table, translations)
        rows = ['/* Generated by PhoneWords/generate.py. Edit the shared phone locales/ja.json. */']
        for key in table:
            translation = translations[key]
            if not key.strip() or not translation.strip():
                raise ValueError(f'Empty sentence at {key!r}')
            for name, value in formats(key, key if lang == 'en' else translation):
                rows.append(f'{quote(name)} = {quote(value)};')
        data = '\n'.join(rows) + '\n'
        path = words / f'{lang}.lproj/Localizable.strings'
        if check:
            if path.read_text(encoding='utf-8') != data:
                raise ValueError(f'Run PhoneWords/generate.py to update {path.name} ({lang})')
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(data, encoding='utf-8')
    print(f'{len(table)} shared phone entries, English and Japanese')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    generate(parser.parse_args().check)
