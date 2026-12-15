import java.io.PrintStream;
import java.util.List;

import org.junit.platform.engine.TestExecutionResult;
import org.junit.platform.engine.discovery.DiscoverySelectors;
import org.junit.platform.launcher.Launcher;
import org.junit.platform.launcher.LauncherDiscoveryRequest;
import org.junit.platform.launcher.TestExecutionListener;
import org.junit.platform.launcher.TestIdentifier;
import org.junit.platform.launcher.core.LauncherDiscoveryRequestBuilder;
import org.junit.platform.launcher.core.LauncherFactory;

/**
 * Runs every test on the classpath under the given package and prints one JSON line per test,
 * prefixed so the runner can tell them apart from the project's own log output:
 *   @@RESULT-<nonce> {"name":"...","status":"passed|failed|aborted","message":"..."}
 *   @@DONE-<nonce>
 * The nonce comes from the runner, so a line the project prints can't pose as a result.
 * Usage: RunTests <nonce> <package>
 */
public class RunTests {

    private static String PREFIX = "@@RESULT ";

    public static void main(String[] args) {
        PrintStream out = System.out;
        String nonce = args[0];
        PREFIX = "@@RESULT-" + nonce + " ";
        String pkg = args[1];
        LauncherDiscoveryRequest request = LauncherDiscoveryRequestBuilder.request()
                .selectors(List.of(DiscoverySelectors.selectPackage(pkg)))
                .build();
        Launcher launcher = LauncherFactory.create();
        launcher.execute(request, new TestExecutionListener() {
            @Override
            public void executionFinished(TestIdentifier id, TestExecutionResult result) {
                boolean container = id.isContainer();
                if (container && result.getStatus() == TestExecutionResult.Status.SUCCESSFUL) return;
                if (container && id.getParentId().isEmpty()) return; // the engine itself
                String status = switch (result.getStatus()) {
                    case SUCCESSFUL -> "passed";
                    case FAILED -> "failed";
                    case ABORTED -> "aborted";
                };
                String message = result.getThrowable().map(RunTests::describe).orElse("");
                String line = PREFIX + "{\"name\":" + json(id.getDisplayName()) + ",\"container\":" + container
                        + ",\"status\":\"" + status + "\",\"message\":" + json(message) + "}";
                out.println(line);
                out.flush();
            }

            @Override
            public void executionSkipped(TestIdentifier id, String reason) {
                String line = PREFIX + "{\"name\":" + json(id.getDisplayName()) + ",\"container\":" + id.isContainer()
                        + ",\"status\":\"skipped\",\"message\":" + json(reason) + "}";
                out.println(line);
                out.flush();
            }
        });
        out.println("@@DONE-" + nonce);
        out.flush();
        System.exit(0);
    }

    private static String describe(Throwable t) {
        StringBuilder sb = new StringBuilder();
        Throwable cur = t;
        int depth = 0;
        while (cur != null && depth < 4) {
            if (depth > 0) sb.append("\nCaused by: ");
            String m = cur.getMessage();
            sb.append(cur.getClass().getSimpleName());
            if (m != null && !m.isBlank()) sb.append(": ").append(m.strip());
            cur = cur.getCause() == cur ? null : cur.getCause();
            depth++;
        }
        String s = sb.toString();
        return s.length() > 1500 ? s.substring(0, 1500) + "…" : s;
    }

    private static String json(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        return sb.append('"').toString();
    }
}
