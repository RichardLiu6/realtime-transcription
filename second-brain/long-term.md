# Long-term

## Apple 开发者账号
- 个人账号 Haoyu Liu，Team WRR3ADG534，Apple ID richardliu130@gmail.com；会员需每年续费（2026-10 续过）
- App Group `group.com.americanbestlife.translate`（主 App + Broadcast 扩展）

## iOS App 的边界
- App 加载线上网站：网页改动部署即生效；原生改动（插件、扩展、Info.plist）要重新传 TestFlight，构建 90 天过期
- App 切到后台时网页被挂起：原生层负责录音和缓存引擎消息，翻译在网页里做
- 分工：云端 session 做不了的（Xcode 打包 / TestFlight 上传、DNS 查询、Resend 后台、Edge Config 读取、Mac / Windows 实机测试）交给用户 Mac 上的本地 session（2026-12-03 用户定）
