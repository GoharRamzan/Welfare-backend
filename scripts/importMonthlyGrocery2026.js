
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

const MONTH = 11;
const YEAR = 2026;

function clean(value) {
    const result = String(value ?? "").trim();
    return result === "" ? null : result;
}

function normalizeRemarks(value) {
    if (!value) return "Approved";

    const status = value.trim().toUpperCase();

    if (status === "APPROVED" || status === "APPROVE") {
        return "Approved";
    }

    if (status === "REJECTED" || status === "REJECT") {
        return "Rejected";
    }

    if (status === "HOLD") {
        return "Hold";
    }

    throw new Error(`Unknown remarks/status: "${value}"`);
}

async function importMonthlyGrocery() {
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
            throw new Error("No grocery records found in TSV file.");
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
                throw new Error(`Missing TSV column: ${header}`);
            }
        }

        const indexes = Object.fromEntries(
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

            const serial = clean(columns[indexes["S.NO"]]);

            if (!serial) {
                throw new Error(
                    `Missing S.NO at file line ${index + 2}.`
                );
            }

            return {
                serial,
                refNo: clean(columns[indexes["REF #"]]),
                remarks: normalizeRemarks(
                    clean(columns[indexes["REMARKS"]])
                ),
            };
        });

        await client.query("BEGIN");

        let inserted = 0;
        let alreadyImported = 0;

        for (const row of rows) {
            // Find the beneficiary created from this original S.NO.
            const mapping = await client.query(
                `SELECT beneficiary_id
                 FROM beneficiary_import_log
                 WHERE batch_name = $1
                   AND source_serial = $2`,
                [BATCH_NAME, row.serial]
            );

            if (mapping.rows.length === 0) {
                throw new Error(
                    `Beneficiary mapping not found for S.NO ${row.serial}.`
                );
            }

            const beneficiaryId = mapping.rows[0].beneficiary_id;

            // Safe rerun: do not insert the same source row twice.
            const existingSource = await client.query(
                `SELECT id
                 FROM monthly_grocery
                 WHERE source_serial = $1
                   AND month_number = $2
                   AND year = $3`,
                [row.serial, MONTH, YEAR]
            );

            if (existingSource.rows.length > 0) {
                alreadyImported++;
                continue;
            }

            // A beneficiary can only appear once in a month.
            const existingBeneficiary = await client.query(
                `SELECT id, source_serial
                 FROM monthly_grocery
                 WHERE beneficiary_id = $1
                   AND month_number = $2
                   AND year = $3`,
                [beneficiaryId, MONTH, YEAR]
            );

            if (existingBeneficiary.rows.length > 0) {
                throw new Error(
                    `Beneficiary ${beneficiaryId} is already in ` +
                    `November 2026 grocery list. ` +
                    `Existing S.NO: ${existingBeneficiary.rows[0].source_serial}, ` +
                    `new S.NO: ${row.serial}.`
                );
            }

            await client.query(
                `INSERT INTO monthly_grocery (
                    beneficiary_id,
                    source_serial,
                    ref_no,
                    month_number,
                    year,
                    remarks
                )
                VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                    beneficiaryId,
                    row.serial,
                    row.refNo,
                    MONTH,
                    YEAR,
                    row.remarks,
                ]
            );

            inserted++;

            console.log(
                `Added: S.NO ${row.serial} | ` +
                `REF# ${row.refNo || "N/A"} | ` +
                `Beneficiary ID ${beneficiaryId} | ${row.remarks}`
            );
        }

        await client.query("COMMIT");

        console.log("\n========== MONTHLY GROCERY IMPORT ==========");
        console.log("Month: November 2026");
        console.log("Total source rows:", rows.length);
        console.log("New grocery records:", inserted);
        console.log("Already imported:", alreadyImported);
        console.log("============================================\n");

    } catch (error) {
        await client.query("ROLLBACK");

        console.error("\nIMPORT FAILED:", error.message);
        console.error("Transaction rolled back. No partial import saved.");

        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

importMonthlyGrocery();
