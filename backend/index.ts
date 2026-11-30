import app from "./app.mjs";
import {
  runDueLeaveEscalations,
  runDueWorkingDayEscalations,
} from "./leave/escalation.js";

const PORT = Number(process.env.PORT) || 4000;

app.listen(PORT, () => {
  console.log(`API listening on http://localhost:${PORT}`);
});

const escalationInterval = setInterval(() => {
  runDueLeaveEscalations().catch((error: unknown) => {
    console.error("Scheduled leave escalation run failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  });
}, 60_000);
escalationInterval.unref();

const workingDayEscalationInterval = setInterval(() => {
  runDueWorkingDayEscalations().catch((error: unknown) => {
    console.error("Scheduled working-day escalation run failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  });
}, 24 * 60 * 60 * 1000);
workingDayEscalationInterval.unref();

runDueLeaveEscalations().catch((error: unknown) => {
  console.error("Initial leave escalation run failed", {
    message: error instanceof Error ? error.message : "Unknown error",
  });

  runDueWorkingDayEscalations().catch((error: unknown) => {
    console.error("Initial working-day escalation run failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  });
});
