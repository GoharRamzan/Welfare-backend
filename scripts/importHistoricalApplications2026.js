require("dotenv").config();
const fs = require("fs");
const path = require("path");
const pool = require("../config/db");

const records = JSON.parse(
  fs.readFileSync(path.join(__dirname, "historical_applications_2026.json"), "utf8")
);

// Convert invalid or non-date Excel values to NULL before sending them to PostgreSQL.
function safeDate(value, fieldName, recordNumber) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const valueText = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueText)) {
    console.warn(`Record ${recordNumber}: invalid ${fieldName} "${valueText}" changed to NULL`);
    return null;
  }
  const parsed = new Date(`${valueText}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== valueText) {
    console.warn(`Record ${recordNumber}: invalid ${fieldName} "${valueText}" changed to NULL`);
    return null;
  }
  return valueText;
}

async function main() {
  const client = await pool.connect();
  let inserted = 0;
  try {
    await client.query("BEGIN");

    const year = 2026;
    const counter = await client.query(
      `INSERT INTO application_counters (year, last_number)
       VALUES ($1, 0)
       ON CONFLICT (year) DO UPDATE SET last_number = application_counters.last_number
       RETURNING last_number`,
      [year]
    );
    let sequence = Number(counter.rows[0].last_number || 0);

    for (const [index, app] of records.entries()) {
      const recordNumber = index + 1;
      if (!app.applicant_name || !app.receiving_date) {
        throw new Error(`Record ${recordNumber} is missing applicant_name or receiving_date`);
      }

      const receivingDate = safeDate(app.receiving_date, "receiving_date", recordNumber);
      const approvalDate = safeDate(app.approval_date, "approval_date", recordNumber);
      const deliveryDate = safeDate(app.delivery_date, "delivery_date", recordNumber);

      sequence += 1;
      const applicationNo = `APP-${year}-${String(sequence).padStart(3, "0")}`;

      await client.query(
        `INSERT INTO applications
          (application_no, receiving_date, applicant_name, guardian_name, cnic, phone,
           address, approval_date, case_type, description, delivery_date, task_status,
           remarks, attachment, application_status, beneficiary_id, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          applicationNo,
          receivingDate,
          app.applicant_name,
          app.guardian_name || null,
          app.cnic || null,
          app.phone || null,
          app.address || null,
          approvalDate,
          app.case_type || null,
          app.description || null,
          deliveryDate,
          app.task_status || "Pending",
          app.remarks || null,
          null,
          app.application_status || "Pending",
          null,
          null,
        ]
      );

      inserted += 1;
      if (inserted % 25 === 0) console.log(`Inserted ${inserted}/${records.length}`);
    }

    await client.query(
      "UPDATE application_counters SET last_number = $1 WHERE year = $2",
      [sequence, year]
    );
    await client.query("COMMIT");
    console.log("2026 historical application import completed successfully.");
    console.log(`Inserted: ${inserted}`);
    console.log(`Application numbers: APP-2026-${String(sequence - inserted + 1).padStart(3, "0")} to APP-2026-${String(sequence).padStart(3, "0")}`);
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("IMPORT FAILED — transaction rolled back.");
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(async (error) => {
  console.error(error && error.stack ? error.stack : error);
  await pool.end();
  process.exitCode = 1;
});
