const fs = require('fs');
const path = require('path');
const { audit } = require('./audit_vrm_files.cjs'); // or inline

const AVATAR_DIR = path.join(__dirname, '..', '..', 'public', 'avatars');

function readGlbJson(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const chunkHeader = Buffer.alloc(8);
  fs.readSync(fd, chunkHeader, 0, 8, 12);
  const chunkLength = chunkHeader.readUInt32LE(0);
  const jsonBuf = Buffer.alloc(chunkLength);
  fs.readSync(fd, jsonBuf, 0, chunkLength, 20);
  fs.closeSync(fd);
  return JSON.parse(jsonBuf.toString('utf8'));
}

['GoodKnight.vrm', 'Cyberpal.vrm', 'AvatarSample_C.vrm', 'AvatarSample_B.vrm'].forEach(file => {
  const gltf = readGlbJson(path.join(AVATAR_DIR, file));
  const blendShapes = gltf.extensions?.VRM?.blendShapeMaster?.blendShapeGroups || [];
  console.log(`=== ${file} ===`);
  blendShapes.forEach(b => {
    console.log(`  name: "${b.name}", presetName: "${b.presetName}"`);
  });
});

