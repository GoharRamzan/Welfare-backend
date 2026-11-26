
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const pool = require("../config/db");

const FILE_PATH = path.join(
  __dirname,
  "data",
  "beneficiaries_grocery.tsv"
);

const BATCH_NAME = "initial-monthly-grocery-beneficiaries-2026";

function clean(value) {
  const result = String(value ?? "").trim();

  if (!result || result.toUpperCase() === "NO USE") {
    return null;
  }

  return result;
}

async function importBeneficiaries() {
  const client = await pool.connect();

  try {
    if (!fs.existsSync(FILE_PATH)) {
      throw new Error(`Data file not found: ${FILE_PATH}`);
    }

    const content = fs.readFileSync(FILE_PATH, "utf8");

    const lines = content
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "");

    if (lines.length < 2) {
      throw new Error("TSV file has no beneficiary records.");
    }

    const headers = lines[0].split("\t").map((h) => h.trim());

    const requiredHeaders = [
      "S.NO",
      "REF #",
      "NAME",
      "FATHER NAME",
      "ADDRESS",
      "CNIC",
      "CONTACT",
      "WHATSAPP NO.",
      "REMARKS",
    ];

    for (const header of requiredHeaders) {
      if (!headers.includes(header)) {
        throw new Error(`Missing column in TSV file: ${header}`);
      }
    }

    const columnIndex = Object.fromEntries(
      headers.map((header, index) => [header, index])
    );

    const rows = lines.slice(1).map((line, index) => {
      const columns = line.split("\t");

      if (columns.length !== headers.length) {
        throw new Error(
          `Invalid columns at file line ${index + 2}. ` +
          `Expected ${headers.length}, got ${columns.length}.`
        );
      }

      return {
        serial: clean(columns[columnIndex["S.NO"]]),
        name: clean(columns[columnIndex["NAME"]]) || "Unknown",
        fatherName: clean(columns[columnIndex["FATHER NAME"]]),
        address: clean(columns[columnIndex["ADDRESS"]]),
        cnic: clean(columns[columnIndex["CNIC"]]),
        phone: clean(columns[columnIndex["CONTACT"]]),
        whatsapp: clean(columns[columnIndex["WHATSAPP NO."]]),
      };
    });

    await client.query("BEGIN");

    // Separate tracking table: S.NO and REF# are NOT stored
    // in the beneficiaries table.
    await client.query(`
      CREATE TABLE IF NOT EXISTS beneficiary_import_log (
        id BIGSERIAL PRIMARY KEY,
        batch_name VARCHAR(150) NOT NULL,
        source_serial VARCHAR(50) NOT NULL,
        beneficiary_id BIGINT NOT NULL
          REFERENCES beneficiaries(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (batch_name, source_serial)
      )
    `);

    let inserted = 0;
    let alreadyImported = 0;

    for (const row of rows) {
      if (!row.serial) {
        throw new Error("A source row is missing its S.NO.");
      }

      const existing = await client.query(
        `SELECT id
         FROM beneficiary_import_log
         WHERE batch_name = $1 AND source_serial = $2`,
        [BATCH_NAME, row.serial]
      );

      if (existing.rows.length > 0) {
        alreadyImported++;
        continue;
      }

      const result = await client.query(
        `INSERT INTO beneficiaries (
          full_name,
          father_name,
          address,
          cnic,
          phone,
          whatsapp_number
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id`,
        [
          row.name,
          row.fatherName,
          row.address,
          row.cnic,
          row.phone,
          row.whatsapp,
        ]
      );

      const beneficiaryId = result.rows[0].id;
      const beneficiaryCode =
        `BEN-${String(beneficiaryId).padStart(6, "0")}`;

      await client.query(
        `UPDATE beneficiaries
         SET beneficiary_code = $1
         WHERE id = $2`,
        [beneficiaryCode, beneficiaryId]
      );

      await client.query(
        `INSERT INTO beneficiary_import_log (
          batch_name,
          source_serial,
          beneficiary_id
        )
        VALUES ($1, $2, $3)`,
        [BATCH_NAME, row.serial, beneficiaryId]
      );

      inserted++;

      console.log(
        `Added: ${beneficiaryCode} | ${row.name} | S.NO ${row.serial}`
      );
    }

    await client.query("COMMIT");

    console.log("\n========== IMPORT SUMMARY ==========");
    console.log("Total source rows:", rows.length);
    console.log("New beneficiaries:", inserted);
    console.log("Already imported:", alreadyImported);
    console.log("====================================\n");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("\nIMPORT FAILED:", error.message);
    console.error("Transaction rolled back. No partial import saved.");
  } finally {
    client.release();
    await pool.end();
  }
}

importBeneficiaries();
