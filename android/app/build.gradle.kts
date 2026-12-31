plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.fnos.walkie"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.fnos.walkie"
        minSdk = 26          // 悬浮窗走 TYPE_APPLICATION_OVERLAY，8.0 起才规范
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlinOptions {
        jvmTarget = "1.8"
    }
}

dependencies {
    // 只依赖 OkHttp（WebSocket 客户端），不引入 AndroidX，减少构建体积与冲突
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
