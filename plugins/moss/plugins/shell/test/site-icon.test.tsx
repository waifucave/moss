// A browser tab's picture: the site's own icon when the tab carries one, as an image only; the type's icon otherwise.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { drawsSiteIcon, SiteIcon } from "../client/SiteIcon";

afterEach(cleanup);

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const globe = <svg data-globe="" />;

describe("a browser tab's picture", () => {
  test("a site icon shows, as an image of the data: URL", () => {
    render(<SiteIcon icon={PNG} fallback={globe} />);
    const img = document.querySelector<HTMLImageElement>("img[data-site-icon]")!;
    expect(img.getAttribute("src")).toBe(PNG);
    expect(img.getAttribute("alt")).toBe("");
    expect(document.querySelector("[data-globe]")).toBeNull();
  });

  test("with none yet, or a site with none, the type's icon", () => {
    render(<SiteIcon icon={undefined} fallback={globe} />);
    expect(document.querySelector("[data-globe]")).not.toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  test("anything but an image's data: URL is never drawn, and nothing is fetched", () => {
    for (const icon of ["https://example.com/favicon.ico", "data:text/html;base64,PGI+", "data:image/svg+xml,<svg onload=x>", "javascript:alert(1)", `data:image/png;base64,${"A".repeat(16 * 1024)}`]) {
      expect(drawsSiteIcon(icon)).toBe(false);
      const r = render(<SiteIcon icon={icon} fallback={globe} />);
      expect(document.querySelector("img")).toBeNull();
      r.unmount();
    }
  });

  test("an icon that doesn't decode falls back, and a new one is tried", () => {
    const r = render(<SiteIcon icon={PNG} fallback={globe} />);
    fireEvent.error(document.querySelector("img")!);
    expect(document.querySelector("[data-globe]")).not.toBeNull();
    const other = "data:image/x-icon;base64,AAABAA==";
    r.rerender(<SiteIcon icon={other} fallback={globe} />);
    expect(document.querySelector("img")?.getAttribute("src")).toBe(other);
  });
});
