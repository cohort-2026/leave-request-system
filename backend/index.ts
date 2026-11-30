import app from "./app.mjs";
import {
  runDueLeaveEscalations,
  runDueWorkingDayEscalations,
} from "./leave/escalation.js";

const PORT = Number(process.env.PORT) || 4000;

app.listen(PORT, () => {
  console.log(`API listening on http://localhost:${PORT}`);
});

function runEscalations() {
  runDueLeaveEscalations().catch((error: unknown) => {
    console.error("Scheduled leave escalation run failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  });
  runDueWorkingDayEscalations().catch((error: unknown) => {
    console.error("Scheduled working-day escalation run failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  });
}

const escalationInterval = setInterval(runEscalations, 60_000);
escalationInterval.unref();
runEscalations();
