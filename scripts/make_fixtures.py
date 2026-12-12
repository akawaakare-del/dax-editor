import csv, os
from datetime import date, timedelta
from pathlib import Path
from openpyxl import Workbook

ROOT = Path(__file__).resolve().parent.parent
OUT = str(ROOT / "tests" / "fixtures")
os.makedirs(OUT, exist_ok=True)

wb = Workbook()
ws = wb.active
ws.title = "销售明细"
ws.append(["订单号", "日期", "产品", "地区", "数量", "金额", "备注"])
prods = ["笔记本电脑", "显示器", "机械键盘", "鼠标", "耳机"]
regions = ["北京", "上海", "广州", "深圳", "成都"]
base = date(2026, 1, 1)
for i in range(1000):
    d = base + timedelta(days=i % 180)
    note = "" if i % 7 else '含,逗号与"引号"的备注'
    ws.append([f"SO{20260000 + i}", d, prods[i % 5], regions[i % 5], (i % 9) + 1, round(100 + i * 1.37, 2), note])

ws2 = wb.create_sheet("产品")
ws2.append(["产品", "类别", "成本价"])
for j, p in enumerate(prods):
    ws2.append([p, "硬件", 50 + j * 10.5])

ws3 = wb.create_sheet("日期")
ws3.append(["日期", "年", "季度", "月份"])
for k in range(36):
    d = date(2026, 1, 1) + timedelta(days=k * 10)
    ws3.append([d, d.year, f"Q{(d.month - 1) // 3 + 1}", d.month])

wb.create_sheet("空表")
wb.save(os.path.join(OUT, "销售测试.xlsx"))

rows = [
    ["姓名", "城市", "备注"],
    ["张三", "北京", '他说，"你好"'],
    ["李四", "上海", "多行\n内容"],
    ["王五", "广州", "金额,1000"],
    ["赵六", "成都", ""],
]
with open(os.path.join(OUT, "中文GBK.csv"), "w", encoding="gbk", newline="") as f:
    csv.writer(f, quoting=csv.QUOTE_ALL).writerows(rows)

with open(os.path.join(OUT, "分号与制表符.csv"), "w", encoding="utf-8-sig", newline="") as f:
    f.write("甲;乙;丙\n1;2;3\n4;5;6\n")
with open(os.path.join(OUT, "制表符.tsv"), "w", encoding="utf-8", newline="") as f:
    f.write("A\tB\tC\n1\t2\t3\n4\t5\t6\n")

with open(os.path.join(OUT, "大文件50000.csv"), "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow(["id", "名称", "数值"])
    for i in range(50000):
        w.writerow([i + 1, f"项目{i + 1}", i * 1.5])

with open(os.path.join(OUT, "无表头.csv"), "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    for i in range(3):
        w.writerow([i + 1, ["张三", "李四", "王五"][i], f"2026-0{i + 1}-05"])

print("fixtures ok:", sorted(os.listdir(OUT)))
