const { crc32, deflateRawSync } = require('node:zlib');

function makeHarZip(files) {
  const localParts=[],directoryParts=[];
  let localOffset=0;
  for(const [name,value] of Object.entries(files)) {
    const key=Buffer.from(name),bytes=Buffer.from(value),packed=deflateRawSync(bytes),crc=crc32(bytes);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(key.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(packed.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(key.length,28);central.writeUInt32LE(localOffset,42);
    localParts.push(local,key,packed);directoryParts.push(central,key);localOffset+=local.length+key.length+packed.length;
  }
  const directory=Buffer.concat(directoryParts),count=Object.keys(files).length,end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(localOffset,16);
  const bytes=Buffer.concat([...localParts,directory,end]);
  return bytes;
}

module.exports = { makeHarZip };
