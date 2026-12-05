package e2e;

import com.sun.net.httpserver.HttpServer;
import jakarta.ws.rs.core.Application;
import java.io.File;
import java.net.URI;
import java.nio.file.Files;
import org.apache.catalina.Context;
import org.apache.catalina.startup.Tomcat;
import org.glassfish.jersey.jdkhttp.JdkHttpServerFactory;
import org.glassfish.jersey.server.ResourceConfig;
import org.springframework.web.context.support.StaticWebApplicationContext;
import org.springframework.web.servlet.DispatcherServlet;

/**
 * Starts real in-process HTTP servers on ephemeral ports for both Spring Web MVC (Tomcat Embed)
 * and Jakarta REST / JAX-RS (Jersey JDK HTTP server).
 */
public final class ServerHarness implements AutoCloseable {
    public final String baseUrl;
    private final Runnable stopper;

    private ServerHarness(String baseUrl, Runnable stopper) {
        this.baseUrl = baseUrl;
        this.stopper = stopper;
    }

    public static ServerHarness startSpring(Object controller) throws Exception {
        Tomcat tomcat = new Tomcat();
        File baseDir = Files.createTempDirectory("tspgen-tomcat-").toFile();
        baseDir.deleteOnExit();
        tomcat.setBaseDir(baseDir.getAbsolutePath());
        tomcat.setPort(0);
        tomcat.getConnector().setEncodedSolidusHandling("passthrough");

        Context ctx = tomcat.addContext("", baseDir.getAbsolutePath());
        StaticWebApplicationContext springCtx = new StaticWebApplicationContext();
        springCtx.getBeanFactory().registerSingleton("apiController", controller);
        springCtx.refresh();

        DispatcherServlet servlet = new DispatcherServlet(springCtx);
        Tomcat.addServlet(ctx, "dispatcher", servlet).setLoadOnStartup(1);
        ctx.addServletMappingDecoded("/*", "dispatcher");
        tomcat.start();

        int port = tomcat.getConnector().getLocalPort();
        return new ServerHarness("http://127.0.0.1:" + port, () -> {
            try {
                tomcat.stop();
                tomcat.destroy();
            } catch (Exception ignored) {}
            springCtx.close();
        });
    }

    public static ServerHarness startJaxRs(Application app) {
        ResourceConfig config = ResourceConfig.forApplication(app);
        HttpServer server = JdkHttpServerFactory.createHttpServer(URI.create("http://127.0.0.1:0/"), config, true);
        int port = server.getAddress().getPort();
        return new ServerHarness("http://127.0.0.1:" + port, () -> server.stop(0));
    }

    @Override
    public void close() {
        stopper.run();
    }
}
