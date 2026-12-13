// Prints and returns characters outside ASCII. They are escaped so javac reads
// this file the same in any locale.
class Solution {
    public String formatCreditYear(int num) {
        String text = "\u03b1\u03b2 caf\u00e9 \ud83d\ude00";
        System.out.println(text);
        return text;
    }
}
