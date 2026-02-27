import os
import re

base_dir = "/home/gotti/Desktop/final defense./backend/src"
SERVICES_DIR = "domain/use-cases/"

# Get a list of all services in PascalCase
services = [f[:-3] for f in os.listdir(os.path.join(base_dir, SERVICES_DIR)) if f.endswith('.ts')]

def fix_content(content):
    for service in services:
        # Match either lowercase or PascalCase version in @domain/use-cases/
        # e.g. @domain/use-cases/messagingService -> @domain/use-cases/MessagingService
        pattern = r"(['\"])@domain/use-cases/" + re.escape(service[0].lower() + service[1:]) + r"(['\"])"
        content = re.sub(pattern, r"\1@domain/use-cases/" + service + r"\2", content)
    return content

files_fixed = 0
for root, dirs, files in os.walk(base_dir):
    for file in files:
        if file.endswith(('.ts', '.js')):
            path = os.path.join(root, file)
            with open(path, 'r') as f:
                original = f.read()
            fixed = fix_content(original)
            if fixed != original:
                with open(path, 'w') as f:
                    f.write(fixed)
                files_fixed += 1
print(f"✅ Fixed imports in {files_fixed} files")
