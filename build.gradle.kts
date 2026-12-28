plugins {
    java
    id("org.springframework.boot") version "4.2.0"
    id("io.spring.dependency-management") version "1.1.7"
}

group = "com.mirukusora26"
version = "0.0.1-SNAPSHOT"
description = "School Classroom"

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(25)
    }
}

repositories {
    mavenCentral()
    providers.gradleProperty("sbeStarterRepository").orNull?.let { location ->
        exclusiveContent {
            forRepository {
                maven {
                    name = "sbeStarter"
                    url = uri(location)
                }
            }
            filter { includeModule("com.mirukusora26.sbe", "sbe-spring-boot-starter") }
        }
    }
}

dependencies {
    implementation("com.mirukusora26.sbe:sbe-spring-boot-starter:0.3.0")
    implementation("org.springframework.boot:spring-boot-starter-flyway")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    runtimeOnly("org.postgresql:postgresql")
    runtimeOnly("org.flywaydb:flyway-database-postgresql")
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<Test> {
    useJUnitPlatform()
}
