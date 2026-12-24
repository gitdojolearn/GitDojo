import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplashController } from "./splash-controller";
import { SPLASH_ATTRIBUTE } from "./splash-script";

let reducedMotion = false;

beforeEach(() => {
  vi.useFakeTimers();
  reducedMotion = false;
  history.replaceState(null, "", "/");
  document.documentElement.removeAttribute(SPLASH_ATTRIBUTE);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("reduce") && reducedMotion,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute(SPLASH_ATTRIBUTE);
});

describe("SplashController", () => {
  it("starts the intro on client-side mount at `/` and clears it on unmount", () => {
    const { unmount } = render(
      <SplashController>
        <div>Intro</div>
      </SplashController>,
    );

    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBe("play");
    unmount();
    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBeNull();
  });

  it("uses static mode on client-side mount when reduced motion is preferred", () => {
    reducedMotion = true;
    render(
      <SplashController>
        <div>Intro</div>
      </SplashController>,
    );

    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBe("static");
  });

  it("does not start the intro on deep links or non-root routes", () => {
    history.replaceState(null, "", "/#courses");
    const first = render(
      <SplashController>
        <div>Intro</div>
      </SplashController>,
    );
    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBeNull();
    first.unmount();

    history.replaceState(null, "", "/learn");
    render(
      <SplashController>
        <div>Intro</div>
      </SplashController>,
    );
    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBeNull();
  });

  it("does not switch back to skip while the hero is settling after fade-out", () => {
    render(
      <>
        <SplashController>
          <div>Intro</div>
        </SplashController>
        <button type="button">Start learning</button>
      </>,
    );

    const splash = screen.getByTestId("splash");
    const animationEnd = new Event("animationend", { bubbles: true });
    Object.defineProperty(animationEnd, "animationName", { value: "gd-splash-out" });

    act(() => {
      splash.dispatchEvent(animationEnd);
    });

    fireEvent.focusIn(screen.getByRole("button", { name: "Start learning" }));
    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBe("play");

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(document.documentElement.getAttribute(SPLASH_ATTRIBUTE)).toBeNull();
  });
});
