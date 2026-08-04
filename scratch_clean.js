const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, 'src', 'pages', 'Datos.jsx');
let content = fs.readFileSync(filePath, 'utf8');

// Find and replace the broken duplicated block
const searchStr = `<Check size={14} strokeWidth={3} />\r\n                                                             </button>\r\n                                                         );                                                      }}\r\n                                                             >\r\n                                                                 <Check size={14} strokeWidth={3} />\r\n                                                             </button>\r\n                                                         );`;

const searchStrLF = searchStr.replace(/\r\n/g, '\n');

if (content.includes(searchStr)) {
    content = content.replace(searchStr, `<Check size={14} strokeWidth={3} />\n                                                             </button>\n                                                         );`);
    console.log("Replaced CRLF!");
} else if (content.includes(searchStrLF)) {
    content = content.replace(searchStrLF, `<Check size={14} strokeWidth={3} />\n                                                             </button>\n                                                         );`);
    console.log("Replaced LF!");
} else {
    // Let's do regex
    const regex = /<Check size=\{14\} strokeWidth=\{3\} \/>\s*<\/button>\s*\);\s*}\s*}\s*>\s*<Check size=\{14\} strokeWidth=\{3\} \/>\s*<\/button>\s*\);/g;
    if (regex.test(content)) {
        content = content.replace(regex, `<Check size={14} strokeWidth={3} />\n                                                             </button>\n                                                         );`);
        console.log("Replaced via regex!");
    } else {
        // Let's do a broader replace
        console.log("Search string not found!");
    }
}

fs.writeFileSync(filePath, content, 'utf8');
