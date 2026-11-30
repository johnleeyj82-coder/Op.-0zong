// Embed the app icon and product name into the Windows .exe without needing Wine.
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  const bin = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(bin);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const id = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map((i) => i.data));
  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (vi) {
    const v = ctx.packager.appInfo.version;
    for (const l of vi.getAllLanguagesForStringValues()) {
      vi.setStringValues(l, {
        ProductName: 'Op. 0zong', FileDescription: 'Op. 0zong', CompanyName: '0zong',
        OriginalFilename: 'Op. 0zong.exe', InternalName: 'Op. 0zong', ProductVersion: v, FileVersion: v,
      });
    }
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(bin);
  fs.writeFileSync(exe, Buffer.from(bin.generate()));
};
