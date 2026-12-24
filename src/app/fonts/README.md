# Fraunces

These are the files Google Fonts serves for Fraunces (v40: `latin`, `latin-ext`, `vietnamese`), with the axes we never vary fixed at the values in `globals.css`. The shapes are the same, and `latin`, which every page loads, is 54 KB instead of 121 KB. `opsz` stays, because browsers match it to the size of the text.

To make them again, for a new version or another weight, get the three `woff2` addresses from `https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT,WONK@9..144,100..900,0..100,0..1` with a current browser and run this on each (`pip install "fonttools[woff]"`):

```bash
fonttools varLib.instancer in.woff2 SOFT=45 WONK=1 wght=500:600 -o out.woff2
```

The `unicode-range` of each is in the same stylesheet. The license is in `fraunces-OFL.txt`.
