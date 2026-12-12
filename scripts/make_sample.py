import csv
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = str(ROOT / "20261204-示例数据-100行.csv")

products = ["笔记本电脑", "显示器", "机械键盘", "无线鼠标", "降噪耳机", "扩展坞"]
regions = ["北京", "上海", "广州", "深圳", "成都", "杭州"]
sellers = ["张伟", "李娜", "王强", "刘洋"]
prices = {"笔记本电脑": 6999.0, "显示器": 1599.0, "机械键盘": 499.0, "无线鼠标": 199.0, "降噪耳机": 899.0, "扩展坞": 329.0}

rows = []
base = date(2026, 1, 1)
for i in range(100):
    d = base + timedelta(days=i * 3)
    p = products[i % len(products)]
    qty = (i % 5) + 1
    price = prices[p]
    rows.append([
        f"SO{2026010000 + i}",
        d.strftime("%Y-%m-%d"),
        p,
        regions[i % len(regions)],
        sellers[i % len(sellers)],
        qty,
        f"{price:.2f}",
        f"{qty * price:.2f}",
    ])

with open(OUT, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f)
    w.writerow(["订单号", "日期", "产品", "地区", "销售员", "数量", "单价", "金额"])
    w.writerows(rows)

print("rows:", len(rows))
