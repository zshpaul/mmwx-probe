plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.mmwx.probe.widget"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "com.mmwx.probe.widget"
        testInstrumentationRunner = "com.mmwx.probe.widget.CredentialUpgradeInstrumentation"
        minSdk = 26
        targetSdk = 35
        versionCode = 29
        versionName = "0.29.0"
    }

    buildTypes {
        release {
            // Opt-in only for the already installed v1閳ユ悧3 signing lineage.
            if (providers.gradleProperty("legacyUpgrade").orNull == "true") {
                signingConfig = signingConfigs.getByName("debug")
            }
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

val copyQuotaPage by tasks.registering(Sync::class) {
    from(rootProject.file("../quota"))
    include("index.html", "styles.css", "app.js")
    into(layout.buildDirectory.dir("generated/quota-assets/quota"))
}
android.sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/quota-assets"))
tasks.named("preBuild") { dependsOn(copyQuotaPage) }
