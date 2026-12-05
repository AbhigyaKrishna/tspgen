plugins {
    java
}

repositories {
    mavenCentral()
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
    sourceSets.main {
        java.srcDirs(
            "generated/features",
            "generated/features-gson",
            "generated/petstore",
            "generated/paging",
            "generated/feed",
            "generated/raw",
            "generated/uploads",
            "generated/paths",
            "generated/secure",
            "generated/versioned",
            "generated/websocket",
            "generated/mapping",
            "generated/errors",
            "generated/bignumbers",
            "generated/lifecycle",
            "generated/contracts",
            "generated/libraries",
        )
    }
}

dependencies {
    implementation("com.fasterxml.jackson.core:jackson-databind:2.18.3")
    implementation("com.google.code.gson:gson:2.12.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Spring Web MVC + WebSocket + embedded Tomcat
    implementation("org.springframework:spring-webmvc:6.2.3")
    implementation("org.springframework:spring-websocket:6.2.3")
    implementation("jakarta.servlet:jakarta.servlet-api:6.0.0")
    implementation("org.apache.tomcat.embed:tomcat-embed-core:10.1.36")
    implementation("org.apache.tomcat.embed:tomcat-embed-websocket:10.1.36")

    // Jakarta REST (JAX-RS 3.1) + Jersey JDK HTTP server
    implementation("jakarta.ws.rs:jakarta.ws.rs-api:3.1.0")
    implementation("org.glassfish.jersey.core:jersey-server:3.1.10")
    implementation("org.glassfish.jersey.containers:jersey-container-jdk-http:3.1.10")
    implementation("org.glassfish.jersey.inject:jersey-hk2:3.1.10")

    // OpenTelemetry API + SDK testing
    implementation("io.opentelemetry:opentelemetry-api:1.47.0")
    testImplementation("io.opentelemetry:opentelemetry-sdk:1.47.0")
    testImplementation("io.opentelemetry:opentelemetry-sdk-testing:1.47.0")

    // JUnit 5
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.4")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
}

tasks.test {
    useJUnitPlatform()
    testLogging {
        events("failed", "skipped")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
