import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Locale;
import java.util.regex.Pattern;

import javax.sql.DataSource;

import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;

/**
 * Added by the exercise runner, not part of the exercise. Wraps every DataSource so SQL that can
 * reach outside the database (H2's Java functions, file and network functions, scripts) is
 * refused, however the string was built. Ordinary SELECT/INSERT/UPDATE/DELETE and table DDL pass.
 */
@AutoConfiguration
public class RunnerSqlGuard {

    private static final Pattern COMMENTS = Pattern.compile("/\\*.*?\\*/|--[^\\n]*", Pattern.DOTALL);
    private static final Pattern DENIED = Pattern.compile(
            "\\b(ALIAS|TRIGGER|AGGREGATE|LINKED|LINK_SCHEMA|FILE_READ|FILE_WRITE|CSVREAD|CSVWRITE|RUNSCRIPT|SCRIPT"
                    + "|BACKUP|JAVA_OBJECT|SHUTDOWN)\\b|U&|^\\s*SET\\b");

    static void check(String sql) throws SQLException {
        if (sql == null) return;
        String flat = COMMENTS.matcher(sql).replaceAll(" ").replace("\"", "").toUpperCase(Locale.ROOT);
        if (DENIED.matcher(flat).find()) {
            throw new SQLException("This SQL isn't allowed in the online runner (it can reach outside the database): "
                    + (sql.length() > 120 ? sql.substring(0, 120) + "…" : sql));
        }
    }

    @Bean
    static BeanPostProcessor runnerSqlGuardPostProcessor() {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String name) {
                if (!(bean instanceof DataSource ds) || Proxy.isProxyClass(bean.getClass())) return bean;
                return proxy(DataSource.class, ds, (target, m, args) -> {
                    Object r = invoke(target, m, args);
                    if (r instanceof Connection c) return proxyConnection(c);
                    if ("unwrap".equals(m.getName())) throw new SQLException("unwrap isn't available in the online runner");
                    return r;
                });
            }
        };
    }

    static Connection proxyConnection(Connection c) {
        return proxy(Connection.class, c, (target, m, args) -> {
            String n = m.getName();
            if (("prepareStatement".equals(n) || "prepareCall".equals(n) || "nativeSQL".equals(n)) && args != null && args[0] instanceof String s) {
                check(s);
            }
            if ("unwrap".equals(n)) throw new SQLException("unwrap isn't available in the online runner");
            Object r = invoke(target, m, args);
            if (r instanceof Statement st && "createStatement".equals(n)) return proxyStatement(st);
            return r;
        });
    }

    static Statement proxyStatement(Statement s) {
        return proxy(Statement.class, s, (target, m, args) -> {
            String n = m.getName();
            if ((n.startsWith("execute") || "addBatch".equals(n)) && args != null && args.length > 0 && args[0] instanceof String sql) {
                check(sql);
            }
            if ("unwrap".equals(n)) throw new SQLException("unwrap isn't available in the online runner");
            return invoke(target, m, args);
        });
    }

    interface Handler<T> {
        Object handle(T target, java.lang.reflect.Method m, Object[] args) throws Throwable;
    }

    @SuppressWarnings("unchecked")
    static <T> T proxy(Class<T> type, T target, Handler<T> h) {
        InvocationHandler ih = (p, m, args) -> {
            if (m.getDeclaringClass() == Object.class) {
                return switch (m.getName()) {
                    case "equals" -> p == args[0];
                    case "hashCode" -> System.identityHashCode(p);
                    case "toString" -> "guarded " + target;
                    default -> invoke(target, m, args);
                };
            }
            return h.handle(target, m, args);
        };
        return (T) Proxy.newProxyInstance(RunnerSqlGuard.class.getClassLoader(), new Class<?>[] {type}, ih);
    }

    static Object invoke(Object target, java.lang.reflect.Method m, Object[] args) throws Throwable {
        try {
            return m.invoke(target, args);
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }
}
