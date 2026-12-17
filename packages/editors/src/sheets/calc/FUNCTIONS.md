# Sheets function compatibility

Generated from `calc/functions.ts` by `functionTable()`; `functions.test.ts` checks that this file is current
and evaluates every listed behavior. Results are shown as a cell displays them (general number format);
arrays are written `{row1;row2}` with `,` between columns. Dates are serial numbers counted from
1899-12-30. Functions not listed return `#NAME?`.

107 functions.

## Math

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| ABS | `ABS(value)` | `=ABS(-4)` → `4` | Absolute value. |
| AVERAGEIF | `AVERAGEIF(range, criterion, [average_range])` | `=AVERAGEIF({1,5,10},">4")` → `7.5`<br>`=AVERAGEIF({1,2},">5")` → `#DIV/0!` | Averages cells that meet a condition. |
| AVERAGEIFS | `AVERAGEIFS(average_range, criteria_range1, criterion1, [criteria_range2, criterion2, ...])` | `=AVERAGEIFS({10,20,30},{"a","b","a"},"a")` → `20` | Averages cells meeting all conditions. |
| COUNTIF | `COUNTIF(range, criterion)` | `=COUNTIF({1,2,3,4},">2")` → `2`<br>`=COUNTIF({"Yes","no","YES"},"yes")` → `2`<br>`=COUNTIF({"a","","b"},"")` → `1`<br>`=COUNTIF({"a","","b"},"<>")` → `2` | Counts cells that meet a condition. |
| COUNTIFS | `COUNTIFS(criteria_range1, criterion1, [criteria_range2, criterion2, ...])` | `=COUNTIFS({1,2,3},">1",{"a","b","b"},"b")` → `2` | Counts positions meeting all conditions. |
| INT | `INT(value)` | `=INT(3.7)` → `3`<br>`=INT(-3.2)` → `-4` | Rounds down to the nearest integer. |
| MOD | `MOD(dividend, divisor)` | `=MOD(10,3)` → `1`<br>`=MOD(-10,3)` → `2`<br>`=MOD(5,0)` → `#DIV/0!` | Remainder after division, with the sign of the divisor. |
| POWER | `POWER(base, exponent)` | `=POWER(2,10)` → `1024`<br>`=POWER(-1,0.5)` → `#NUM!` | Raises a number to a power. |
| PRODUCT | `PRODUCT(value1, [value2, ...])` | `=PRODUCT(2,3,4)` → `24` | Multiplies numbers. |
| ROUND | `ROUND(value, [places])` | `=ROUND(2.5)` → `3`<br>`=ROUND(-2.5)` → `-3`<br>`=ROUND(1.005,2)` → `1.01`<br>`=ROUND(1234,-2)` → `1200` | Rounds half away from zero to a number of decimal places (negative places round to tens, hundreds…). |
| ROUNDDOWN | `ROUNDDOWN(value, [places])` | `=ROUNDDOWN(1.29,1)` → `1.2`<br>`=ROUNDDOWN(-1.29,1)` → `-1.2` | Rounds toward zero. |
| ROUNDUP | `ROUNDUP(value, [places])` | `=ROUNDUP(1.21,1)` → `1.3`<br>`=ROUNDUP(-1.21,1)` → `-1.3` | Rounds away from zero. |
| SQRT | `SQRT(value)` | `=SQRT(16)` → `4`<br>`=SQRT(-1)` → `#NUM!` | Square root. |
| SUM | `SUM(value1, [value2, ...])` | `=SUM(1,2,3)` → `6`<br>`=SUM({1,2;3,4})` → `10`<br>`=SUM({1,"x",TRUE})` → `1`<br>`=SUM("2",TRUE)` → `3`<br>`=SUM(0.1,0.2)` → `0.3` | Adds numbers. Text and blanks in ranges are ignored. Text typed directly as an argument is converted; text inside ranges and arrays is ignored. |
| SUMIF | `SUMIF(range, criterion, [sum_range])` | `=SUMIF({1,5,10},">4")` → `15`<br>`=SUMIF({"a","b","a"},"a",{1,2,3})` → `4`<br>`=SUMIF({"apple","avocado","kiwi"},"a*",{1,2,4})` → `3`<br>`=SUMIF({1,2,3},"<>2")` → `4` | Adds cells that meet a condition. sum_range is resized from its top-left cell to the size of range, like Excel. |
| SUMIFS | `SUMIFS(sum_range, criteria_range1, criterion1, [criteria_range2, criterion2, ...])` | `=SUMIFS({1,2,3},{"a","b","a"},"a",{5,5,6},">5")` → `3`<br>`=SUMIFS({1,2},{1,2},">0")` → `3` | Adds cells that meet all conditions. |
| SUMPRODUCT | `SUMPRODUCT(array1, [array2, ...])` | `=SUMPRODUCT({1,2,3},{4,5,6})` → `32` | Multiplies corresponding entries of equal-size arrays and adds the products. |

## Statistical

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| AVERAGE | `AVERAGE(value1, [value2, ...])` | `=AVERAGE(1,2,3)` → `2`<br>`=AVERAGE({1,"x",3})` → `2`<br>`=AVERAGE({"x"})` → `#DIV/0!` | Arithmetic mean of numbers. |
| CORREL | `CORREL(data_y, data_x)` | `=CORREL({1,2,3},{2,4,6})` → `1`<br>`=CORREL({1,2,3},{3,2,1})` → `-1` | Pearson correlation of two equal-size ranges (pairs where both are numbers). |
| COUNT | `COUNT(value1, [value2, ...])` | `=COUNT({1,"a",TRUE,3})` → `2`<br>`=COUNT(1,"2","x")` → `2` | Counts numbers. |
| COUNTA | `COUNTA(value1, [value2, ...])` | `=COUNTA({1,"a",TRUE,""})` → `4` | Counts non-empty values (including text, booleans and errors). Empty text ("") returned by a formula is counted, as in Excel and Sheets. |
| COUNTBLANK | `COUNTBLANK(range)` | `=COUNTBLANK({1,"",3})` → `1` | Counts empty cells, including cells with empty text. |
| LARGE | `LARGE(data, k)` | `=LARGE({3,9,4},2)` → `4`<br>`=LARGE({1},2)` → `#NUM!` | k-th largest number. |
| MAX | `MAX(value1, [value2, ...])` | `=MAX(4,-1,7)` → `7` | Largest number (0 when there are none). |
| MEDIAN | `MEDIAN(value1, [value2, ...])` | `=MEDIAN(3,1,2)` → `2`<br>`=MEDIAN(1,2,3,4)` → `2.5` | Middle number. |
| MIN | `MIN(value1, [value2, ...])` | `=MIN(4,-1,7)` → `-1`<br>`=MIN({"a"})` → `0` | Smallest number (0 when there are none). |
| MODE | `MODE(value1, [value2, ...])` | `=MODE(1,2,2,3,3)` → `2`<br>`=MODE(1,2,3)` → `#N/A` | Most frequent number (the first one when tied). |
| MODE.SNGL | `MODE.SNGL(value1, [value2, ...])` | `=MODE.SNGL(4,4,5)` → `4` | Most frequent number (the first one when tied). Same as MODE. |
| PERCENTILE | `PERCENTILE(array, percentile)` | `=PERCENTILE({1,2,3,4},0.25)` → `1.75`<br>`=PERCENTILE({1,2,3},1.5)` → `#NUM!` | Value at a percentile (0–1), interpolating inclusively. |
| PERCENTILE.INC | `PERCENTILE.INC(array, percentile)` | `=PERCENTILE.INC({10,20},0.5)` → `15` | Value at a percentile (0–1), interpolating inclusively. Same as PERCENTILE. |
| QUARTILE | `QUARTILE(array, quart)` | `=QUARTILE({1,2,3,4,5},1)` → `2`<br>`=QUARTILE({1,2,3,4,5},4)` → `5` | Quartile 0–4 (minimum, Q1, median, Q3, maximum). |
| QUARTILE.INC | `QUARTILE.INC(array, quart)` | — | Quartile 0–4 (minimum, Q1, median, Q3, maximum). Same as QUARTILE. |
| RANK | `RANK(value, data, [is_ascending])` | `=RANK(3,{1,3,5})` → `2`<br>`=RANK(3,{1,3,5},1)` → `2`<br>`=RANK(5,{5,5,1})` → `1`<br>`=RANK(9,{1,2})` → `#N/A` | Rank of a number in a list (1 = largest unless is_ascending is 1). |
| RANK.EQ | `RANK.EQ(value, data, [is_ascending])` | — | Rank of a number in a list (1 = largest unless is_ascending is 1). Same as RANK. |
| SMALL | `SMALL(data, k)` | `=SMALL({3,9,4},1)` → `3` | k-th smallest number. |
| STDEV | `STDEV(value1, [value2, ...])` | `=ROUND(STDEV(2,4,4,4,5,5,7,9),4)` → `2.1381`<br>`=STDEV(1)` → `#DIV/0!` | Sample standard deviation. |
| STDEV.P | `STDEV.P(value1, [value2, ...])` | `=STDEV.P(2,4,4,4,5,5,7,9)` → `2` | Population standard deviation. |
| STDEV.S | `STDEV.S(value1, [value2, ...])` | `=ROUND(STDEV.S(1,2,3,4),4)` → `1.291` | Sample standard deviation. Same as STDEV. |
| VAR | `VAR(value1, [value2, ...])` | `=VAR(1,2,3,4)` → `1.66666666666667` | Sample variance. |
| VAR.P | `VAR.P(value1, [value2, ...])` | `=VAR.P(1,2,3,4)` → `1.25` | Population variance. |
| VAR.S | `VAR.S(value1, [value2, ...])` | `=VAR.S(2,4)` → `2` | Sample variance. Same as VAR. |

## Logical

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| AND | `AND(logical1, [logical2, ...])` | `=AND(TRUE,1>0)` → `TRUE`<br>`=AND(TRUE,FALSE)` → `FALSE` | TRUE when all are TRUE. |
| IF | `IF(logical_test, [value_if_true], [value_if_false])` | `=IF(1>2,"yes","no")` → `no`<br>`=IF(TRUE,5)` → `5`<br>`=IF(FALSE,5)` → `FALSE`<br>`=IF(TRUE,1,1/0)` → `1`<br>`=IF({1,0},"a","b")` → `{a,b}` | Chooses a result by a condition. Only the chosen branch is calculated. |
| IFERROR | `IFERROR(value, value_if_error)` | `=IFERROR(1/0,"none")` → `none`<br>`=IFERROR(5,0)` → `5` | Replaces any error with a fallback. |
| IFNA | `IFNA(value, value_if_na)` | `=IFNA(NA(),"missing")` → `missing`<br>`=IFNA(1/0,"x")` → `#DIV/0!` | Replaces #N/A with a fallback. |
| IFS | `IFS(condition1, value1, [condition2, value2, ...])` | `=IFS(1>2,"a",2>1,"b")` → `b`<br>`=IFS(FALSE,1)` → `#N/A` | Returns the value for the first TRUE condition. |
| NOT | `NOT(logical)` | `=NOT(1>2)` → `TRUE` | Reverses TRUE and FALSE. |
| OR | `OR(logical1, [logical2, ...])` | `=OR(FALSE,1>0)` → `TRUE`<br>`=OR({0,0})` → `FALSE` | TRUE when any is TRUE. |
| XOR | `XOR(logical1, [logical2, ...])` | `=XOR(TRUE,FALSE)` → `TRUE`<br>`=XOR(TRUE,TRUE)` → `FALSE` | TRUE when an odd number are TRUE. |

## Lookup

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| CHOOSE | `CHOOSE(index, choice1, [choice2, ...])` | `=CHOOSE(2,"a","b","c")` → `b`<br>`=CHOOSE(4,"a")` → `#VALUE!` | Returns the choice at a position (only that choice is calculated). |
| HLOOKUP | `HLOOKUP(search_key, range, index, [is_sorted])` | `=HLOOKUP("b",{"a","b";1,2},2,FALSE)` → `2` | Finds a key in the first row and returns a value from the same column. |
| INDEX | `INDEX(reference, [row], [column])` | `=INDEX({1,2;3,4},2,1)` → `3`<br>`=INDEX({1,2;3,4},0,2)` → `{2;4}`<br>`=INDEX({1,2,3},2)` → `2`<br>`=INDEX({1,2;3,4},3,1)` → `#REF!` | Value (or row/column when 0) at a position within a range. |
| MATCH | `MATCH(search_key, range, [search_type])` | `=MATCH("b",{"a","b","c"},0)` → `2`<br>`=MATCH(25,{10,20,30})` → `2`<br>`=MATCH(25,{30,20,10},-1)` → `1`<br>`=MATCH("q",{"a"},0)` → `#N/A` | Position of a key in a row or column (1 = sorted ascending, 0 = exact, -1 = sorted descending). |
| VLOOKUP | `VLOOKUP(search_key, range, index, [is_sorted])` | `=VLOOKUP("b",{"a",1;"b",2},2,FALSE)` → `2`<br>`=VLOOKUP(25,{10,"low";20,"mid";30,"high"},2)` → `mid`<br>`=VLOOKUP("z",{"a",1},2,FALSE)` → `#N/A`<br>`=VLOOKUP("a",{"a",1},3,FALSE)` → `#REF!`<br>`=VLOOKUP("b*",{"apple",1;"banana",2},2,FALSE)` → `2` | Finds a key in the first column and returns a value from the same row. is_sorted defaults to TRUE (approximate match) as in Excel and Sheets. Exact matches support * and ? wildcards. |
| XLOOKUP | `XLOOKUP(search_key, lookup_range, result_range, [missing_value], [match_mode], [search_mode])` | `=XLOOKUP("b",{"a";"b"},{1;2})` → `2`<br>`=XLOOKUP("z",{"a";"b"},{1;2},"none")` → `none`<br>`=XLOOKUP(25,{10;20;30},{"x";"y";"z"},,-1)` → `y`<br>`=XLOOKUP(25,{10;20;30},{"x";"y";"z"},,1)` → `z`<br>`=XLOOKUP("a",{"a";"b";"a"},{1;2;3},,0,-1)` → `3`<br>`=XLOOKUP("b",{"a";"b"},{1,10;2,20})` → `{2,20}` | Finds a key in one row or column and returns the matching item (or row/column) of another. Binary search modes (±2) are treated as linear search in the same direction. |
| XMATCH | `XMATCH(search_key, lookup_range, [match_mode], [search_mode])` | `=XMATCH("c",{"a","b","c"})` → `3`<br>`=XMATCH(15,{10,20,30},1)` → `2`<br>`=XMATCH("b?",{"a","bx"},2)` → `2` | Position of a key (exact by default) with optional next smaller/larger or wildcard match. |

## Text

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| CONCAT | `CONCAT(value1, [value2, ...])` | `=CONCAT("a",1,TRUE)` → `a1TRUE`<br>`=CONCAT({"x","y"})` → `xy` | Joins text, including every cell of ranges. |
| CONCATENATE | `CONCATENATE(value1, [value2, ...])` | `=CONCATENATE("Total: ",12.5)` → `Total: 12.5` | Joins text values. Ranges are joined cell by cell (Sheets behavior). |
| EXACT | `EXACT(text1, text2)` | `=EXACT("a","A")` → `FALSE`<br>`=EXACT("a","a")` → `TRUE` | TRUE when two texts are identical (case-sensitive). |
| FIND | `FIND(search_for, text_to_search, [starting_at])` | `=FIND("b","abcb")` → `2`<br>`=FIND("b","abcb",3)` → `4`<br>`=FIND("B","abc")` → `#VALUE!` | Position of text (case-sensitive). |
| LEFT | `LEFT(text, [num_chars])` | `=LEFT("Budget",3)` → `Bud`<br>`=LEFT("x")` → `x`<br>`=LEFT("x",-1)` → `#VALUE!` | First characters of text. |
| LEN | `LEN(text)` | `=LEN("héllo")` → `5`<br>`=LEN(123.5)` → `5` | Number of characters. |
| LOWER | `LOWER(text)` | `=LOWER("ABC")` → `abc` | Lowercase. |
| MID | `MID(text, start, num_chars)` | `=MID("spreadsheet",7,5)` → `sheet` | Characters from the middle of text (start at 1). |
| PROPER | `PROPER(text)` | `=PROPER("hello wORLD-wide")` → `Hello World-Wide` | Capitalizes the first letter of each word. |
| REPLACE | `REPLACE(text, position, length, new_text)` | `=REPLACE("abcdef",2,3,"X")` → `aXef` | Replaces part of text by position. |
| REPT | `REPT(text, number_of_times)` | `=REPT("ab",3)` → `ababab` | Repeats text. |
| RIGHT | `RIGHT(text, [num_chars])` | `=RIGHT("Budget",3)` → `get` | Last characters of text. |
| SEARCH | `SEARCH(search_for, text_to_search, [starting_at])` | `=SEARCH("B","abc")` → `2`<br>`=SEARCH("c?","abcde")` → `3` | Position of text (case-insensitive, * and ? wildcards). |
| SUBSTITUTE | `SUBSTITUTE(text, search_for, replace_with, [occurrence])` | `=SUBSTITUTE("a-b-c","-","+")` → `a+b+c`<br>`=SUBSTITUTE("a-b-c","-","+",2)` → `a-b+c` | Replaces occurrences of text (all, or only the n-th). |
| TEXT | `TEXT(number, format)` | `=TEXT(1234.5,"#,##0.00")` → `1,234.50`<br>`=TEXT(0.25,"0%")` → `25%`<br>`=TEXT(45322,"yyyy-mm-dd")` → `2024-01-31` | Formats a number as text with a pattern such as "0.00", "#,##0", "0%" or "yyyy-mm-dd". Supports the custom pattern subset described in the number format docs. |
| TEXTJOIN | `TEXTJOIN(delimiter, ignore_empty, text1, [text2, ...])` | `=TEXTJOIN(", ",TRUE,{"a","","b"})` → `a, b`<br>`=TEXTJOIN("-",FALSE,{"a","","b"})` → `a--b` | Joins text with a delimiter, optionally skipping empty values. |
| TRIM | `TRIM(text)` | `=TRIM("  a   b ")` → `a b` | Removes leading and trailing spaces and collapses inner runs of spaces. |
| UPPER | `UPPER(text)` | `=UPPER("abc")` → `ABC` | Uppercase. |
| VALUE | `VALUE(text)` | `=VALUE("1,234.5")` → `1234.5`<br>`=VALUE("12%")` → `0.12`<br>`=VALUE("abc")` → `#VALUE!` | Converts text that looks like a number, percent, currency or date to a number. |

## Date

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| DATE | `DATE(year, month, day)` | `=DATE(2024,1,31)` → `45322`<br>`=DATE(2024,13,1)` → `45658`<br>`=DATE(124,1,1)` → `45292` | Date serial from year, month and day (months and days overflow into the next month or year). Serials count days from 1899-12-30, matching Excel and Sheets for dates after February 1900. |
| DATEDIF | `DATEDIF(start_date, end_date, unit)` | `=DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"Y")` → `3`<br>`=DATEDIF(DATE(2024,1,31),DATE(2024,3,1),"M")` → `1`<br>`=DATEDIF(DATE(2024,1,1),DATE(2024,3,1),"D")` → `60` | Difference between dates in "Y", "M", "D", "MD", "YM" or "YD". |
| DATEVALUE | `DATEVALUE(date_text)` | `=DATEVALUE("2024-01-31")` → `45322` | Date serial from text such as "2024-01-31" or "1/31/2024". |
| DAY | `DAY(date)` | `=DAY(45322)` → `31` | Day of the month of a date. |
| DAYS | `DAYS(end_date, start_date)` | `=DAYS(DATE(2024,3,1),DATE(2024,2,1))` → `29` | Number of days between two dates. |
| EDATE | `EDATE(start_date, months)` | `=EDATE(45322,1)` → `45351`<br>`=TEXT(EDATE(DATE(2024,3,31),-1),"yyyy-mm-dd")` → `2024-02-29` | Same day a number of months away (clamped to the month’s last day). |
| EOMONTH | `EOMONTH(start_date, months)` | `=TEXT(EOMONTH(DATE(2024,1,15),1),"yyyy-mm-dd")` → `2024-02-29` | Last day of the month a number of months away. |
| MONTH | `MONTH(date)` | `=MONTH(45322)` → `1` | Month (1–12) of a date. |
| NETWORKDAYS | `NETWORKDAYS(start_date, end_date, [holidays])` | `=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,7))` → `5`<br>`=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,7),DATE(2024,1,1))` → `4` | Working days (Monday–Friday) between two dates inclusive, excluding holidays. |
| NOW | `NOW()` | `=NOW()` → `45657.4375` | Current date and time (recalculates). |
| TIME | `TIME(hour, minute, second)` | `=TIME(12,0,0)` → `0.5` | Time of day as a fraction of a day. |
| TODAY | `TODAY()` | `=TODAY()` → `45657` | Today’s date (recalculates). Tests use a fixed clock of 2024-12-31 10:30 local time. |
| WEEKDAY | `WEEKDAY(date, [type])` | `=WEEKDAY(45322)` → `4`<br>`=WEEKDAY(45322,2)` → `3` | Day of the week: type 1 (default) Sunday = 1; type 2 Monday = 1; type 3 Monday = 0. |
| YEAR | `YEAR(date)` | `=YEAR(45322)` → `2024`<br>`=YEAR("2023-06-15")` → `2023` | Year of a date. |

## Array

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| FILTER | `FILTER(range, condition, [if_empty])` | `=FILTER({1;2;3},{1;2;3}>1)` → `{2;3}`<br>`=FILTER({1,2,3},{TRUE,FALSE,TRUE})` → `{1,3}`<br>`=FILTER({1;2},{FALSE;FALSE},"none")` → `none`<br>`=FILTER({1;2},{FALSE;FALSE})` → `#N/A` | Rows (or columns) of a range where the condition is TRUE. Spills. |
| SEQUENCE | `SEQUENCE(rows, [columns], [start], [step])` | `=SEQUENCE(3)` → `{1;2;3}`<br>`=SEQUENCE(2,2,0,10)` → `{0,10;20,30}` | A grid of sequential numbers. Spills. |
| SORT | `SORT(range, [sort_column], [is_ascending], [by_column])` | `=SORT({3;1;2})` → `{1;2;3}`<br>`=SORT({3;1;2},1,-1)` → `{3;2;1}`<br>`=SORT({"b",1;"a",2},2,FALSE)` → `{a,2;b,1}` | Sorted copy of a range (stable; blanks last). Spills. is_ascending accepts TRUE/FALSE (Sheets) or 1/-1 (Excel). |
| SORTBY | `SORTBY(range, by_range1, [order1, ...])` | `=SORTBY({"a";"b";"c"},{3;1;2})` → `{b;c;a}` | Sorts a range by other ranges (stable; blanks last). Spills. |
| TRANSPOSE | `TRANSPOSE(range)` | `=TRANSPOSE({1,2,3})` → `{1;2;3}` | Swaps rows and columns. Spills. |
| UNIQUE | `UNIQUE(range, [by_column], [exactly_once])` | `=UNIQUE({"a";"b";"A";"c"})` → `{a;b;c}`<br>`=UNIQUE({1;2;2;3},,TRUE)` → `{1;3}` | Distinct rows (case-insensitive) in first-seen order. Spills. |

## Financial

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| FV | `FV(rate, nper, pmt, [pv], [type])` | `=ROUND(FV(0.05,10,-100),2)` → `1257.79`<br>`=FV(0,10,-100)` → `1000` | Future value of periodic payments. |
| IRR | `IRR(cashflow_amounts, [rate_guess])` | `=ROUND(IRR({-1000,300,400,500}),4)` → `0.089` | Internal rate of return of periodic cash flows. |
| NPV | `NPV(rate, value1, [value2, ...])` | `=ROUND(NPV(0.1,-1000,500,600),2)` → `-45.08` | Net present value of future cash flows at the end of each period. |
| PMT | `PMT(rate, nper, pv, [fv], [type])` | `=ROUND(PMT(0.05/12,360,200000),2)` → `-1073.64`<br>`=PMT(0,10,1000)` → `-100` | Periodic payment for a loan or annuity. |
| PV | `PV(rate, nper, pmt, [fv], [type])` | `=ROUND(PV(0.05,10,-100),2)` → `772.17` | Present value of periodic payments. |
| RATE | `RATE(nper, pmt, pv, [fv], [type], [guess])` | `=ROUND(RATE(10,-100,800),4)` → `0.0428` | Interest rate per period of an annuity. |

## Info

| Function | Syntax | Tested behaviors | Notes |
| --- | --- | --- | --- |
| ISBLANK | `ISBLANK(value)` | `=ISBLANK("")` → `FALSE` | TRUE for an empty cell. |
| ISERROR | `ISERROR(value)` | `=ISERROR(1/0)` → `TRUE` | TRUE for any error value. |
| ISNA | `ISNA(value)` | `=ISNA(NA())` → `TRUE` | TRUE for #N/A. |
| ISNUMBER | `ISNUMBER(value)` | `=ISNUMBER(5)` → `TRUE`<br>`=ISNUMBER("5")` → `FALSE` | TRUE for a number. |
| ISTEXT | `ISTEXT(value)` | `=ISTEXT("a")` → `TRUE` | TRUE for text. |
| NA | `NA()` | `=NA()` → `#N/A` | The #N/A error (value not available). |
