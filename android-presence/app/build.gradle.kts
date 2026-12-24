import java.util.Properties

plugins {
    id("com.android.application")
}

val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

fun propOrEmpty(key: String): String =
    (localProps.getProperty(key) ?: System.getenv(key) ?: "").replace("\"", "")

android {
    namespace = "dev.carbon.presence"
    compileSdk = 34

    defaultConfig {
        minSdk = 26
        targetSdk = 34
        versionCode = 8
        versionName = "2.2.0"
        buildConfigField("String", "DEFAULT_HUB_URL", "\"https://carbon.is-a.dev/presence/v1/ingest\"")
    }

    flavorDimensions += "formfactor"
    productFlavors {
        create("phone") {
            dimension = "formfactor"
            applicationId = "dev.carbon.presence.phone"
            resValue("string", "app_name", "Carbon Presence")
            buildConfigField("String", "DEVICE_TYPE", "\"phone\"")
            buildConfigField("String", "DEFAULT_DEVICE_TOKEN", "\"${propOrEmpty("PRESENCE_TOKEN_PHONE")}\"")
        }
        create("tv") {
            dimension = "formfactor"
            applicationId = "dev.carbon.presence.tv"
            resValue("string", "app_name", "Carbon TV Presence")
            buildConfigField("String", "DEVICE_TYPE", "\"tv\"")
            buildConfigField("String", "DEFAULT_DEVICE_TOKEN", "\"${propOrEmpty("PRESENCE_TOKEN_TV")}\"")
        }
    }

    signingConfigs {
        create("releaseKey") {
            val ks = rootProject.file("carbon-release.keystore")
            if (ks.exists()) {
                storeFile = ks
                storePassword = propOrEmpty("CARBON_KS_PASS").ifBlank { "carbon_presence_2026" }
                keyAlias = "carbonpresence"
                keyPassword = propOrEmpty("CARBON_KS_PASS").ifBlank { "carbon_presence_2026" }
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val ks = rootProject.file("carbon-release.keystore")
            signingConfig = if (ks.exists()) signingConfigs.getByName("releaseKey") else signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
}
