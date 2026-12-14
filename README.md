# 罪城字幕网页恢复记录
私有备份，供恢复核对使用，尚未完成源码交付准备。生产部署 f14a7120-e2e6-487f-9d34-ace52504434c，app.js 的 build 为 bc4e769a1629680b。SHA256SUMS.txt 记录本地文件哈希，路径相对于 deployment-f14a7120。

已保存 Cloudflare Pages 清单中 15/19 项。Chrome 拦截了 sw.js、upstream-readme.md、sample-audio/harbor.wav。未取得 admin.html。worker.js 是客户端脚本。此备份不含服务端、激活数据或离线资源包。不要直接发布本仓库的内容。

上游候选为 [cuicui-V5/gtavi-radio-zh-android](https://github.com/cuicui-V5/gtavi-radio-zh-android/tree/v1.1.1) v1.1.1，提交 7c6c750942adc345813265fd322a0f32e99f1977，另存于 upstream-android。生产构建实际使用的上游提交尚待原工程确认。

需找回 subtitle-radio-android/subtitle/pwa/engine.cpp、build.py、sw.js、updates.js、相关依赖与补丁，并核对生成流程。worker.js 使用 _selectLibraries、_hostColumn 等接口。检查相应源码、授权与构建后再决定交付范围。

