# Statement preview: the PDF, the lines read and what is wrong

**Why:** a refused statement shows one sentence. The owner can't see which line
or balance failed, and neither can we. First case: an HDFC statement refused
with "a printed balance doesn't match the running balances".

**Approach (approved 2026-12-25):** PDF pages drawn as pictures on the server
with the saved password, and the lines of the latest refused read kept beside
their problems. Not chosen: a link to the locked PDF (its password would have to
be typed every time) and drawing in the browser (the password would leave the
server).

**Lines read.** `finance_statements.reading` (jsonb, `StatementReading`) holds
the last refused read: every row with its printed balance, the balance expected
after the row before, and a problem in words; dated lines the AI left out; every
opening/closing figure with its printed words and whether it fits. Redacted
text only. Replaced by each read, null once checked. It explains a refusal and
never takes part in accepting a statement. Nothing is booked from it.

**PDF.** `GET /api/finance/statements/[statementId]/pages/[page]` returns one
page as a PNG and the page count in `X-Page-Count`. Owner only. The file comes
from Gmail again, under the same sender check as a read, and is opened with the
sender's saved password. The password never leaves the server; file and pictures
are never stored, `Cache-Control: no-store`. Works for checked statements too.

**Screen.** On the statement page: "Lines read" (refused statements) and "PDF",
usable at 375px. **Assistant and MCP:** `get_statement` returns the lines read
and balances with their problems, in rupees; not the pictures.

**Limits:** the picture shows the page as the bank printed it, with full names
and numbers, to its owner only.
