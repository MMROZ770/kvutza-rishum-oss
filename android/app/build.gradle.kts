import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Optional release signing settings from a file outside the repository.
val keystoreProps = Properties().apply {
    System.getenv("RISHUM_KEYSTORE_PROPERTIES")?.let { path ->
        file(path).inputStream().use { load(it) }
    }
}

android {
    namespace = "org.kvutza.rishum"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.kvutza.rishum"
        minSdk = 26
        targetSdk = 36
        // raise both for every release (a build machine may pass -PversionCode=N to test an update)
        // 36 / 1.7.0: the Bluetooth mesh on the phone (the first Google Play upload); the tablet build of 36 has no mesh
        versionCode = (project.findProperty("versionCode") as String?)?.toInt() ?: 36
        versionName = "1.7.0"
        val serverUrl = providers.gradleProperty("rishumBaseUrl").getOrElse("https://rishum.school.example")
        require(Regex("""https://[A-Za-z0-9.-]+(:[0-9]+)?""").matches(serverUrl)) { "Set rishumBaseUrl to an HTTPS origin" }
        buildConfigField("String", "BASE_URL", "\"$serverUrl\"")
    }

    // Two editions from the same code and the same version numbers (android/README.md, "גרסת הטלפון"):
    //  - tablet: the app the managed tablets run, exactly as before (same id, key, permissions, kiosk and self-update).
    //  - phone: the Google Play app for staff phones. No device owner, no self-update, no install permission, no location, no
    //    Wi-Fi picker; the manifest overlay in src/phone removes them, and BuildConfig.PHONE turns their code off at run time.
    // Both are signed with the same key (for Play it is the upload key).
    flavorDimensions += "edition"
    productFlavors {
        create("tablet") {
            dimension = "edition"
            applicationId = "org.kvutza.rishum"
            buildConfigField("boolean", "PHONE", "false")
        }
        create("phone") {
            dimension = "edition"
            applicationId = "org.kvutza.rishum.phone"
            buildConfigField("boolean", "PHONE", "true")
        }
    }

    signingConfigs {
        if (keystoreProps.getProperty("storeFile") != null) {
            create("release") {
                storeFile = file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
        debug {
            // a separate app on the same device, so a test build never replaces the real one
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // the app bundle keeps every language in the base APK (the interface is Hebrew only)
    bundle { language { enableSplit = false } }

    lint {
        abortOnError = false
        checkReleaseBuilds = true
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.activity:activity-ktx:1.12.4")
    // the phone only (the tablet gets neither):
    // passkeys inside the WebView (WebSettingsCompat.setWebAuthenticationSupport)
    "phoneImplementation"("androidx.webkit:webkit:1.18.0")
    // Play Integrity: the server trusts the phone with the personal codes' list (PlayIntegrity.kt)
    "phoneImplementation"("com.google.android.play:integrity:1.6.0")
    constraints {
        // Play services bring androidx.fragment 1.1.0, older than the activity-result API (lint InvalidFragmentVersionForActivityResult).
        // Only the version it comes in is raised; this adds no library of its own.
        "phoneImplementation"("androidx.fragment:fragment:1.8.9")
    }
    // JVM tests only (app/src/test; nothing of these goes into an APK): the personal code check and the Wi-Fi reveal log.
    // org.json: Android's own copy is a stub off the device.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
