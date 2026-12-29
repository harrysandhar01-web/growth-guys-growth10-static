"""Read-only live archive regression check. Requires Playwright and Chromium."""
import os
from playwright.sync_api import sync_playwright, expect

URL = "https://growthguysgrowth10.ca/verification-archive/#check-2760001"


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 850})
    page.goto(URL)
    expect(page.locator('#root a[href="#check-2760001"]').first).to_be_attached()
    page.evaluate("async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
    expect(page.locator("#check-2760001")).to_be_in_viewport()
    expect(page.locator("#check-2760001")).to_contain_text("2026-10-08")
    page.locator("#dated-record-links summary").first.click()
    expect(page.locator("#dated-record-links a").first).to_be_visible()
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        for width in (390, 1440):
            check(browser, width)
        browser.close()
