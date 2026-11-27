import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import time

from playwright.sync_api import sync_playwright, expect

with TemporaryDirectory() as tmp:
    info = Path(tmp) / "fixture.json"
    env = dict(os.environ, FIXTURE_FILE=str(info), PORT="3187", TEST_PG_PORT="54846")
    server = subprocess.Popen(["node", "--import", "tsx", "scripts/local-preview.mts"], env=env)
    try:
        # Creating the disposable PostgreSQL cluster can take 30–60 s on Windows.
        for _ in range(1200):
            if info.exists() and info.stat().st_size:
                break
            if server.poll() is not None:
                raise RuntimeError("Preview startup failed")
            time.sleep(.1)
        else:
            raise RuntimeError("Preview did not start within 120 seconds")
        fixture = json.loads(info.read_text())
        origin = fixture["url"]
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"), args=["--no-sandbox"])
            customer = browser.new_page(viewport={"width":390,"height":844})
            customer.on("pageerror",lambda e: print("Browser error:",str(e),flush=True))
            customer.goto(origin + "/?tag=" + fixture["tag"])
            # One menu for every counter in the theatre: no store picker.
            expect(customer.get_by_role("heading",name="Popcorn")).to_be_visible()
            expect(customer.get_by_role("heading",name="Beverages")).to_be_visible()
            customer.get_by_role("button",name="Add Salted popcorn").first.click()
            customer.get_by_role("button",name="View order").click()
            customer.get_by_role("button",name="Place order").click()
            customer.get_by_role("button",name="Complete test payment").click()
            expect(customer.get_by_role("heading",name="Order confirmed")).to_be_visible()
            customer.reload()
            expect(customer.get_by_role("heading",name="Order confirmed")).to_be_visible()
            operator=browser.new_page()
            operator.goto(origin+"/staff")
            operator.get_by_label("Email",exact=True).fill(fixture["members"][0]["email"])
            operator.get_by_label("Password",exact=True).fill(fixture["pass"])
            operator.get_by_role("button",name="Sign in",exact=True).click()
            # Wait for the store console before navigating, so the session cookie is set.
            expect(operator.locator(".dash")).to_be_visible(timeout=15000)
            # Owners land on the dashboard; live orders is its own section.
            operator.goto(origin+"/owner?view=orders")
            for label in ["Accept","Ready","Pick up for delivery","Mark delivered"]:
                operator.get_by_role("button",name=label,exact=True).click()
            expect(customer.get_by_role("heading",name="Enjoy the show")).to_be_visible(timeout=12000)
            operator.goto(origin+"/owner?view=statement")
            # Customers pay the theatre directly: the full amount is kept, with the payment reference and no commission.
            expect(operator.get_by_text("fixture_pay_",exact=False)).to_be_visible(timeout=12000)
            expect(operator.get_by_text("Cinezo takes no commission",exact=False)).to_be_visible()
            # The store changes modes after completing its first staff delivery.
            operator.goto(origin+"/owner?view=team")
            operator.get_by_label("Seat delivery team").select_option("claim")
            expect(operator.get_by_label("Seat delivery team")).to_have_value("claim")
            runner = browser.new_page()
            runner.goto(origin+"/staff")
            runner.get_by_label("Email",exact=True).fill(fixture["members"][1]["email"])
            runner.get_by_label("Password",exact=True).fill(fixture["pass"])
            runner.get_by_role("button",name="Sign in",exact=True).click()
            expect(runner.get_by_role("heading",name="Deliveries")).to_be_visible()
            for mode in ["claim","pickup","assigned"]:
                if mode=="assigned":
                    operator.goto(origin+"/owner?view=team")
                    operator.get_by_label("Seat delivery team").select_option("assigned")
                    expect(operator.get_by_label("Seat delivery team")).to_have_value("assigned")
                operator.goto(origin+"/owner?view=orders")
                customer.get_by_role("button",name="Order something else").click()
                customer.get_by_role("button",name="Add Salted popcorn").first.click()
                customer.get_by_role("button",name="View order").click()
                customer.get_by_text("I'll collect" if mode=="pickup" else "To my seat").click()
                customer.get_by_role("button",name="Place order").click()
                customer.get_by_role("button",name="Complete test payment").click()
                for label in ["Accept","Ready"]:
                    operator.get_by_role("button",name=label,exact=True).click()
                if mode=="pickup":
                    code=customer.locator(".oa-code strong").inner_text().strip()
                    operator.get_by_label("Collection code").fill(code)
                    operator.get_by_role("button",name="Confirm collection").click()
                    expect(customer.get_by_role("heading",name="Enjoy the show")).to_be_visible(timeout=12000)
                else:
                    if mode=="assigned":
                        operator.get_by_label("Assign runner").select_option(fixture["members"][1]["user"])
                    else:
                        runner.get_by_role("button",name="Claim",exact=True).click()
                    runner.get_by_role("button",name="Pick up for delivery").click()
                    runner.get_by_role("button",name="Mark delivered").click()
                    expect(customer.get_by_role("heading",name="Enjoy the show")).to_be_visible(timeout=12000)
            # One cart from two counters, paid once, held for the interval and released by the kitchen.
            customer.get_by_role("button",name="Order something else").click()
            customer.get_by_role("button",name="Add Salted popcorn").first.click()
            customer.get_by_role("button",name="Add Cold coffee").first.click()
            customer.get_by_role("button",name="View order").click()
            customer.get_by_text("At the interval").click()
            customer.get_by_role("button",name="Place order").click()
            customer.get_by_role("button",name="Complete test payment").click()
            expect(customer.get_by_role("heading",name="Saved for the interval")).to_be_visible()
            expect(customer.locator(".oa-part")).to_have_count(2)
            operator.goto(origin+"/owner?view=orders")
            operator.get_by_role("button",name="Interval started").click()
            expect(customer.get_by_role("heading",name="Order confirmed")).to_be_visible(timeout=12000)
            browser.close()
            print("PASS: five browser journeys: staff delivery, runner self-claim, counter pickup, assigned runner and a two-counter interval cart; customer reload and commission-free statement verified")
    finally:
        server.terminate()
        server.wait(timeout=10)
