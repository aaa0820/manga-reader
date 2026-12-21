package io.github.aaa0820.apkinstaller

import androidx.core.content.FileProvider

/**
 * 独立子类：主 app 已声明 androidx FileProvider（${applicationId}.fileprovider），
 * 同类名再声明会 manifest merger 合并冲突（Build #187），故用子类+独立 authorities。
 */
class ApkInstallerFileProvider : FileProvider()
