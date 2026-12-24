// What MOSS Voice says itself among an answer's own words: what stands where only the eye can follow, and that something waits for the person. Short, and in the
// language he speaks; in another language than these it is left out, never said in a wrong one.
interface Words { code: string; table(rows: number): string; card: string }

const WORDS: Readonly<Record<string, Words>> = {
  ar: { code: "بعض الشيفرة.", table: (n) => `جدول، عدد الصفوف: ${n}.`, card: "هناك ما ينتظر موافقتك على الشاشة." },
  de: { code: "Etwas Code.", table: (n) => `Eine Tabelle mit ${n} ${n === 1 ? "Zeile" : "Zeilen"}.`, card: "Auf dem Bildschirm wartet etwas auf dein OK." },
  en: { code: "Some code.", table: (n) => `A table with ${n} ${n === 1 ? "row" : "rows"}.`, card: "Something on the screen needs your OK." },
  es: { code: "Algo de código.", table: (n) => `Una tabla con ${n} ${n === 1 ? "fila" : "filas"}.`, card: "Algo en la pantalla necesita tu aprobación." },
  fr: { code: "Un peu de code.", table: (n) => `Un tableau de ${n} ${n === 1 ? "ligne" : "lignes"}.`, card: "Quelque chose à l'écran attend ton accord." },
  it: { code: "Del codice.", table: (n) => `Una tabella con ${n} ${n === 1 ? "riga" : "righe"}.`, card: "Qualcosa sullo schermo aspetta il tuo OK." },
  ja: { code: "コードです。", table: (n) => `${n}行の表です。`, card: "画面で確認が必要なものがあります。" },
  ko: { code: "코드입니다.", table: (n) => `${n}행짜리 표입니다.`, card: "화면에 승인이 필요한 것이 있습니다." },
  nl: { code: "Wat code.", table: (n) => `Een tabel met ${n} ${n === 1 ? "rij" : "rijen"}.`, card: "Op het scherm wacht iets op je akkoord." },
  pl: { code: "Fragment kodu.", table: (n) => `Tabela, liczba wierszy: ${n}.`, card: "Coś na ekranie czeka na twoją zgodę." },
  pt: { code: "Um pouco de código.", table: (n) => `Uma tabela com ${n} ${n === 1 ? "linha" : "linhas"}.`, card: "Algo na tela precisa da sua aprovação." },
  ru: { code: "Фрагмент кода.", table: (n) => `Таблица, строк: ${n}.`, card: "На экране что-то ждёт вашего согласия." },
  sv: { code: "Lite kod.", table: (n) => `En tabell med ${n} ${n === 1 ? "rad" : "rader"}.`, card: "Något på skärmen väntar på ditt OK." },
  tr: { code: "Biraz kod.", table: (n) => `${n} satırlık bir tablo.`, card: "Ekranda onayını bekleyen bir şey var." },
  uk: { code: "Фрагмент коду.", table: (n) => `Таблиця, рядків: ${n}.`, card: "На екрані щось чекає на вашу згоду." },
  zh: { code: "一段代码。", table: (n) => `一个${n}行的表格。`, card: "屏幕上有内容需要你确认。" },
};

export const wordsIn = (language: string | undefined): Words | undefined => WORDS[(language ?? "en").toLowerCase().split("-")[0]!];
