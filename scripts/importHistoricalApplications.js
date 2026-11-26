
require("dotenv").config();

const fs = require("fs");
const path = require("path");
const pool = require("../config/db");

const BATCH_KEY = "historical-followup-2025-v1";
const DATA_PATH = path.join(__dirname, "historical_applications_2025.json");

async function importApplications() {
    let db;
    let committed = false;

    try {
        console.log("Starting historical applications import...");

        if (!process.env.DATABASE_URL) {
            throw new Error("DATABASE_URL is missing from .env");
        }

        if (!fs.existsSync(DATA_PATH)) {
            throw new Error(`JSON file not found: ${DATA_PATH}`);
        }

        const records = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));

        if (!Array.isArray(records) || records.length !== 600) {
            throw new Error(
                `Expected 600 records, found ${records?.length ?? "invalid data"}`
            );
        }

        console.log(`JSON loaded: ${records.length} records`);

        for (const [index, record] of records.entries()) {
            if (!record.receiving_date || !record.applicant_name) {
                throw new Error(`Missing required data at record ${index + 1}`);
            }

            const date = new Date(record.receiving_date);

            if (Number.isNaN(date.getTime())) {
                throw new Error(
                    `Invalid receiving_date at record ${index + 1}: ${record.receiving_date}`
                );
            }
        }

        db = await pool.connect();
        console.log("Database connected.");

        await db.query("BEGIN");

        await db.query(`
            CREATE TABLE IF NOT EXISTS application_import_batches (
                batch_key TEXT PRIMARY KEY,
                imported_count INTEGER NOT NULL,
                imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `);

        const batchCheck = await db.query(
            `SELECT imported_count
             FROM application_import_batches
             WHERE batch_key = $1`,
            [BATCH_KEY]
        );

        if (batchCheck.rows.length > 0) {
            throw new Error(
                `Import already completed: ${batchCheck.rows[0].imported_count} records.`
            );
        }

        const years = [
            ...new Set(
                records.map(record =>
                    Number(String(record.receiving_date).slice(0, 4))
                )
            )
        ].sort((a, b) => a - b);

        const nextNumbers = {};

        for (const year of years) {
            await db.query(
                `INSERT INTO application_counters (year, last_number)
                 VALUES ($1, 0)
                 ON CONFLICT (year) DO NOTHING`,
                [year]
            );

            const counter = await db.query(
                `SELECT last_number
                 FROM application_counters
                 WHERE year = $1
                 FOR UPDATE`,
                [year]
            );

            const existing = await db.query(
                `SELECT application_no
                 FROM applications
                 WHERE application_no LIKE $1`,
                [`APP-${year}-%`]
            );

            let highest = 0;

            const pattern = new RegExp(`^APP-${year}-(\\d+)$`);

            for (const row of existing.rows) {
                const match = row.application_no.match(pattern);

                if (match) {
                    highest = Math.max(highest, Number(match[1]));
                }
            }

            nextNumbers[year] = Math.max(
                Number(counter.rows[0].last_number) || 0,
                highest
            );
        }

        const insertSql = `
            INSERT INTO applications (
                application_no,
                receiving_date,
                applicant_name,
                guardian_name,
                cnic,
                phone,
                address,
                approval_date,
                case_type,
                description,
                delivery_date,
                application_status,
                task_status,
                remarks,
                amount,
                attachment,
                beneficiary_id
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9,
                $10, $11, $12, $13, $14, NULL, NULL, NULL
            )
        `;

        let inserted = 0;

        for (const record of records) {
            const year = Number(
                String(record.receiving_date).slice(0, 4)
            );

            nextNumbers[year]++;

            const applicationNo =
                `APP-${year}-${String(nextNumbers[year]).padStart(3, "0")}`;

            await db.query(insertSql, [
                applicationNo,
                record.receiving_date,
                record.applicant_name,
                record.guardian_name || null,
                record.cnic || null,
                record.phone || null,
                record.address || null,
                record.approval_date || null,
                record.case_type || null,
                record.description || null,
                record.delivery_date || null,
                record.application_status || "Pending",
                record.task_status || "Pending",
                record.remarks || null
            ]);

            inserted++;

            if (inserted % 100 === 0) {
                console.log(`${inserted}/600 records processed...`);
            }
        }

        for (const year of years) {
            await db.query(
                `UPDATE application_counters
                 SET last_number = $1
                 WHERE year = $2`,
                [nextNumbers[year], year]
            );
        }

        await db.query(
            `INSERT INTO application_import_batches
             (batch_key, imported_count)
             VALUES ($1, $2)`,
            [BATCH_KEY, inserted]
        );

        await db.query("COMMIT");
        committed = true;

        console.log("================================");
        console.log(`SUCCESS: ${inserted} applications imported.`);
        console.log("Old Excel application numbers ignored.");
        console.log("Beneficiaries were not created.");
        console.log("Import completed successfully.");
        console.log("================================");

    } catch (error) {
        if (db && !committed) {
            try {
                await db.query("ROLLBACK");
                console.log("Transaction rolled back.");
            } catch (rollbackError) {
                console.error("Rollback error:", rollbackError);
            }
        }

        console.error("IMPORT FAILED:");
        console.error(error);
        process.exitCode = 1;

    } finally {
        if (db) db.release();

        await pool.end().catch(error => {
            console.error("Pool close error:", error);
        });
    }
}

importApplications();
