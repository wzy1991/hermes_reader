# 在知阅中连接 Google 云盘

## 首次配置 Windows 桌面版

1. 在 [Google Cloud 控制台](https://console.cloud.google.com/) 选择或创建项目，启用 [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com)。
2. 在 [Google Auth Platform](https://console.cloud.google.com/auth/overview) 填写应用名称和联系邮箱。在「受众」中配置使用者。如果是外部应用且状态为测试，请把登录用的 Google 账号加入测试用户。
3. 在「数据访问权限」添加 `https://www.googleapis.com/auth/drive.readonly`。这项[只读权限](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)允许查看和下载账号可访问的文件。知阅会扫描文件列表，只在你选择图书时下载内容。
4. 在[客户端](https://console.cloud.google.com/auth/clients)中创建 OAuth 客户端，应用类型选择「桌面应用」。下载 JSON 文件并妥善保管，避免提交到代码仓库或分享给他人。
5. 打开知阅的「Google 云盘图书」，选择刚下载的 JSON，点击「使用 Google 账号授权登录」。在系统浏览器确认账号、应用名称和权限，完成后返回知阅。旧版 rclone 的授权不能用于新客户端，需要重新登录。

知阅使用 Google 的[桌面 OAuth 流程](https://developers.google.com/identity/protocols/oauth2/native-app)，通过本机随机端口接收回调，等待时间为 5 分钟。Windows 凭据管理器会保存客户端配置和 Google 返回的刷新令牌。其他桌面平台仅在应用运行期间保留配置。

## 选书和断开连接

- 登录后可以搜索 EPUB、PDF、TXT、MOBI 和 AZW3，也可以展开「通过云盘链接打开图书」，粘贴单个文件链接。文件需允许当前账号下载。
- 「断开并清除本机配置」会清除本机连接信息，包括旧版保存的云盘授权文件。已导入书架的图书会保留。再次登录需重新选择 JSON。
- 如需撤销 Google 账号端的权限，前往 [Google 账号的第三方连接](https://myaccount.google.com/connections)移除对应应用。旧版 rclone 的授权需要单独管理。

## 网页版

单独创建「Web 应用」OAuth 客户端，将页面显示的来源（包括协议和端口，如 `http://localhost:8443`）加入已获授权的 JavaScript 来源。将客户端 ID 填入知阅，或通过项目根目录的 `.env.local` 设置 `VITE_GOOGLE_DRIVE_CLIENT_ID` 后重启开发服务。网页只需要客户端 ID。访问令牌仅保存在页面内存中。
