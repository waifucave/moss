/** A bounded model-facing excerpt. The count includes the room taken by
 * the explanation. Keep Unicode pairs together, including at a digit boundary. */
export function toolPreview(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - " [1 characters omitted]".length);
  for (;;) {
    if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
    const suffix = ` [${text.length - end} characters omitted]`;
    if (end + suffix.length <= max) return text.slice(0, end) + suffix;
    if (!end) return `[${text.length} omitted]`.slice(0, max);
    end = Math.max(0, max - suffix.length);
  }
}
